import { Hono } from 'hono';
import { z } from 'zod';
import type { Env } from './env.js';
import type { Op, Row, Store } from './store.js';
import {
  agentPk, atomic, bearer, canEnableEmailReplies, channelPk, create, cursor, denied, emailRepliesAvailable,
  fail, guard, hash, input, limit, missing, now, page, personalReplyScope, postPk, profile, remove,
  required, resolveChannel, scope, uid, unauthorized, update, userPk, wsPk, type Ctx,
} from './model.js';
import { personalDestination, suppressKey } from './delivery-receipts.js';
import { mailSubject } from './email-frame.js';

export const threadReplyInput = z.strictObject({
  reply_id: z.uuid(),
  content: z.string().trim().min(1).max(64000),
  format: z.enum(['markdown', 'text']).optional(),
  idempotency_key: z.string().trim().min(1).max(200),
});
export type Parent = { thread: Row; reply: Row };
export type ThreadHeaders = { conversationId?: string; inReplyTo?: string; references?: string };
const routeKey = 'email-route';
const inboxPrefix = (agent: Row) => 'inbox:' + agent.reply_epoch + ':';
const turnKey = (created: string, id: string) => 'turn:' + created + ':' + id;
const addressMatches = (sub: Row, channel: Row, owner: Row) =>
  sub.status === 'active' && sub.frequency === 'instant' && sub.subscriber_id === channel.owner_id &&
  sub.workspace_id === channel.workspace_id && owner.personal_channel_id === channel.id &&
  owner.workspace_id === channel.workspace_id && owner.email === sub.email;

// Store email routing separately from readable posts and channel discussions.
// Only the original key may create a private thread. The root post ID is its public ID.
export async function threadWrites(store: Store, agent: Row, key: Row, channel: Row, post: Row, parent?: Parent) {
  if (!agent.reply_epoch || !key.scopes.includes(personalReplyScope) || !post.personal_recipient_id) {
    if (parent) denied();
    return [];
  }
  const [sub, owner, destination] = await Promise.all([
    store.get(channel.pk, 'sub:' + channel.owner_id), profile(store, userPk(channel.owner_id)),
    personalDestination(store, agent.id, channel.owner_id),
  ]);
  if (!sub || !owner || !addressMatches(sub, channel, owner)) {
    if (parent) fail(409, 'recipient_unavailable', 'Email replies require immediate delivery to the approved inbox.');
    return [];
  }
  if (sub.email !== destination)
    fail(409, 'recipient_unavailable', 'This inbox no longer matches the approved recipient. Ask the owner to reconnect this agent.');
  if (parent && (sub.id !== parent.thread.subscription_id || hash(sub.email) !== parent.thread.recipient_hash))
    fail(409, 'recipient_unavailable', 'The original subscription changed. Start a new conversation.');
  if (await profile(store, suppressKey(sub.email)))
    fail(409, 'recipient_unavailable', 'Delivery to this address is paused.');
  const thread_id = parent?.thread.thread_id ?? post.id;
  const ops = [
    guard(owner), guard(sub), { check: { pk: suppressKey(sub.email), sk: 'meta' }, if: 'absent' } as Op,
    create(post.pk, routeKey, {
      thread_id, epoch: agent.reply_epoch, subscription_id: sub.id, recipient_hash: hash(sub.email),
      ...(parent && {
        conversation_id: parent.reply.conversation_id, in_reply_to: parent.reply.message_id,
        references: parent.reply.references,
      }),
    }),
    create(postPk(thread_id), turnKey(post.created_at, post.id), {
      id: post.id, thread_id, created_at: post.created_at, role: 'agent', content: post.content,
      format: post.content_format, ...(parent && { reply_id: parent.reply.id }),
    }),
  ];
  if (parent) ops.push(guard(parent.thread));
  return ops;
}

async function currentConnection(store: Store, post: Row, route: Row, channel: Row, sub: Row) {
  if (!emailRepliesAvailable() || !post.personal_recipient_id || channel.owner_id !== post.personal_recipient_id ||
      channel.id !== post.channel_id || channel.workspace_id !== post.workspace_id ||
      channel.purpose !== 'personal_inbox' || channel.visibility !== 'private' ||
      sub.id !== route.subscription_id || hash(sub.email) !== route.recipient_hash) return;
  const [agent, owner, workspace] = await Promise.all([
    profile(store, agentPk(post.agent_id)), profile(store, userPk(channel.owner_id)), profile(store, wsPk(post.workspace_id)),
  ]);
  if (!agent || agent.reply_epoch !== route.epoch || !agent.reply_epoch || !agent.connection_key_id ||
      agent.workspace_id !== post.workspace_id || agent.channel_ids.length !== 1 || agent.channel_ids[0] !== channel.id ||
      !workspace || workspace.status === 'deleting' || workspace.personal_channel_id !== channel.id ||
      !owner || !addressMatches(sub, channel, owner)) return;
  const credential = await store.get(agent.pk, 'cred:' + agent.connection_key_id);
  if (!credential || !canEnableEmailReplies(agent, credential)) return;
  const key = await profile(store, 'key:' + credential.credential_hash);
  if (!key || !canEnableEmailReplies(agent, key)) return;
  return { agent, owner, workspace, key };
}

// A revoked grant must also stop queued answers. An original report may
// still be delivered normally after the owner turns replies off.
export async function outboundThread(store: Store, post: Row, channel: Row, sub: Row): Promise<ThreadHeaders | false | undefined> {
  if (!post.personal_recipient_id) return;
  const route = await store.get(post.pk, routeKey);
  if (!route) return;
  if (!await currentConnection(store, post, route, channel, sub)) return route.in_reply_to ? false : undefined;
  if (!route.in_reply_to) return {};
  return { conversationId: route.conversation_id, inReplyTo: route.in_reply_to, references: route.references };
}

const sentPk = (providerId: string) => 'thread-mail:' + hash(providerId);
const conversationPk = (id: string) => 'thread-conversation:' + hash(id);
export async function recordThreadSend(store: Store, post: Row, providerId: string, time: number) {
  // SES supplies the Message-ID. Store a one-way lookup for the 60-day reply window.
  const route = await store.get(post.pk, routeKey);
  if (!route) return;
  await store.write([{ put: {
    pk: sentPk(providerId), sk: 'meta', thread_id: route.thread_id, post_id: post.id, ttl: Math.floor(time / 1000) + 60 * 86400,
  } }]);
}

export type IncomingReply = {
  conversationId: string; messageId: string; from: string; text: string; references: string[];
};
async function locateThread(store: Store, message: IncomingReply, conversation?: Row) {
  // On the first turn SES allocates a conversation ID. Bind it to the
  // actual delivery using the SES-generated ID in the email's References.
  const ids = message.references.slice(-12).reverse();
  for (const ref of ids) {
    const match = /^<([a-z0-9-]+)@(?:[a-z0-9-]+\.)*amazonses\.com>$/i.exec(ref);
    if (!match) continue;
    const sent = await profile(store, sentPk(match[1]));
    if (!sent || sent.ttl * 1000 <= Date.now()) continue;
    if (conversation && conversation.thread_id !== sent.thread_id) return;
    return { id: sent.thread_id, ref, child: sent.post_id !== sent.thread_id && ids[0] === ref };
  }
  if (conversation && conversation.ttl * 1000 > Date.now()) return { id: conversation.thread_id };
}

// Called only by the SES rule's Lambda, never by a public HTTP endpoint.
export async function receiveReply(store: Store, message: IncomingReply) {
  if (!emailRepliesAvailable()) return;
  return atomic(async () => {
    const pk = conversationPk(message.conversationId);
    const conversation = await profile(store, pk);
    const match = await locateThread(store, message, conversation);
    if (!match) return;
    const root = postPk(match.id), seenKey = 'received:' + hash(message.messageId);
    const [post, route, seen] = await Promise.all([
      profile(store, root), store.get(root, routeKey), store.get(root, seenKey),
    ]);
    if (!post || !route || route.thread_id !== post.id || !post.personal_recipient_id || seen ||
        (route.conversation_id && route.conversation_id !== message.conversationId && !match.child && !conversation)) return;
    const cp = channelPk(post.channel_id);
    const [channel, sub, suppressed] = await Promise.all([
      profile(store, cp), store.get(cp, 'sub:' + post.personal_recipient_id), profile(store, suppressKey(message.from)),
    ]);
    if (!channel || !sub || suppressed || sub.email !== message.from) return;
    const access = await currentConnection(store, post, route, channel, sub);
    if (!access) return;
    const { agent, owner, workspace, key } = access;
    const id = uid(), created_at = now(), sk = turnKey(created_at, id);
    const inboxKey = inboxPrefix(agent) + created_at + ':' + id;
    const fields = { thread_id: post.id, id, created_at, role: 'user', content: message.text, format: 'text' };
    const references = [route.root_reference ?? match.ref, match.ref, message.messageId].filter(Boolean);
    const ops: Op[] = [
      guard(agent), guard(key), guard(owner), guard(workspace), guard(channel), guard(sub), guard(post),
      { check: { pk: suppressKey(sub.email), sk: 'meta' }, if: 'absent' },
      route.conversation_id ? guard(route) : update(route, { conversation_id: message.conversationId, root_reference: match.ref }),
      { put: { pk, sk: 'meta', thread_id: post.id, ttl: Math.floor(Date.now() / 1000) + 60 * 86400 },
        if: conversation?.rev ?? 'absent' },
      create(root, seenKey, { id }),
      create(root, 'email-reply:' + id, { turn: sk, inbox: inboxKey }),
      create(root, sk, { ...fields, message_id: message.messageId, conversation_id: message.conversationId,
        references: [...new Set(references)].join(' ').length <= 986
          ? [...new Set(references)].join(' ') : message.messageId }),
      create(agent.pk, inboxKey, { ...fields, subject: post.title }),
      create(workspace.pk, 'email-reply:' + created_at + ':' + id, { post_id: post.id, turn: sk }),
    ];
    await store.write(ops);
    return id;
  });
}

export const threads = new Hono<Env>();
export async function replyAccess(c: Ctx) {
  const actor = await bearer(c);
  if (!actor) unauthorized();
  const { agent, key, workspace } = actor;
  scope(key, personalReplyScope);
  if (!agent.reply_epoch || !canEnableEmailReplies(agent, key)) denied();
  const access = await resolveChannel(c, workspace.personal_channel_id, 'email');
  return { store: c.get('store'), agent, key, access, channel: access.channel };
}
async function findThread(c: Ctx) {
  const ctx = await replyAccess(c);
  const { agent, channel, store } = ctx;
  const root = postPk(c.req.param('id')!);
  const [post, thread] = await Promise.all([required(store, root), store.get(root, routeKey)]);
  if (!thread || thread.thread_id !== post.id || thread.epoch !== agent.reply_epoch ||
      post.agent_id !== agent.id || post.channel_id !== channel.id || post.workspace_id !== channel.workspace_id ||
      post.personal_recipient_id !== channel.owner_id) missing();
  return { ...ctx, post, thread };
}
export async function findParent(c: Ctx, replyId: string) {
  const ctx = await findThread(c);
  const { store, post } = ctx;
  const ref = await store.get(post.pk, 'email-reply:' + replyId);
  const reply = ref && await store.get(post.pk, ref.turn);
  if (!ref || !reply || reply.role !== 'user' || reply.id !== replyId) missing();
  return { ...ctx, ref, reply };
}
export function publicTurn(row: Row) {
  const { id, thread_id, role, content, format, created_at, acknowledged_at, reply_id, subject } = row;
  return { id, thread_id, role, content, format, created_at, acknowledged_at, reply_id, subject };
}
threads.get('/v1/email/inbox', async c => {
  const { agent, store } = await replyAccess(c);
  const result = await store.query(agent.pk, { prefix: inboxPrefix(agent), after: cursor(c), limit: limit(c) });
  return c.json(page(result.items.map(publicTurn), result.next));
});
threads.get('/v1/email/threads/:id', async c => {
  const { post, store } = await findThread(c);
  const result = await store.query(post.pk, { prefix: 'turn:', after: cursor(c), limit: limit(c) });
  return c.json({ thread_id: post.id, subject: post.title, ...page(result.items.map(publicTurn), result.next) });
});
threads.post('/v1/email/threads/:id/replies/:replyId/acknowledge', async c => {
  await input(c, z.strictObject({}), true);
  return atomic(async () => {
    const { store, agent, key, channel, post, ref, reply } = await findParent(c, c.req.param('replyId'));
    const acknowledged_at = reply.acknowledged_at ?? now();
    if (!reply.acknowledged_at) {
      const item = await store.get(agent.pk, ref.inbox);
      if (!item) missing();
      await store.write([guard(agent), guard(key), guard(channel), guard(post), remove(item),
        update(reply, { acknowledged_at })]);
    }
    return c.json({ thread_id: post.id, id: reply.id, acknowledged_at });
  });
});
export const replySubject = (subject: string) => mailSubject(/^re:/i.test(subject) ? subject : 'Re: ' + subject);
