import { Hono } from 'hono';
import { z } from 'zod';
import type { ContactReply } from './contact-mail.js';
import type { Env } from './env.js';
import type { Op, Row, Store } from './store.js';
import {
  active, contactPk, contactNotice, contactPrincipal, contactUser, ownerGuards, connectionGuards,
  type Principal, type Relation,
} from './contacts.js';
import {
  atomic, audit, create, cursor, denied, DomainError, envInt, fail, full, guard, hash, human, input,
  limit, missing, now, page, profile, remove, required, uid, update, type Ctx,
} from './model.js';
import { suppressKey } from './delivery-receipts.js';

export const conversations = new Hono<Env>();
const messageInput = z.strictObject({
  content: z.string().trim().min(1).max(8000),
  idempotency_key: z.string().trim().min(1).max(200),
  request_approval: z.boolean().optional(),
});
export const sharedMessageInput = messageInput.extend({ in_reply_to: z.uuid().optional() });
export const startConversationInput = messageInput.extend({
  contact_id: z.uuid(), subject: z.string().trim().min(1).max(140).regex(/^[^\r\n]+$/),
});
type MessageInput = z.infer<typeof sharedMessageInput>;
const conversationPk = (id: string) => 'conversation:' + id;
const topicKey = (r: Row) => 'topic:' + r.updated_at + ':' + r.id;
const draftKey = (id: string) => 'draft:' + id;
const draftIndex = (p: Principal) => 'review:' + p.account.id + ':';
const inboxPrefix = 'contact-inbox:';
const receiptKey = (id: string) => 'contact-receipt:' + id;
const messageKey = (sequence: number) => 'message:' + String(sequence).padStart(14, '0');
function topic(r: Row) {
  const { id, contact_id, subject, updated_at } = r;
  return { id, contact_id, subject, updated_at };
}
export function sharedMessage(r: Row) {
  const { id, conversation_id, contact_id, author, agent_name, email, content, created_at } = r;
  return { id, conversation_id, contact_id, author, agent_name, email, content, created_at };
}
const visibleDraft = (rel: Relation, draft: Row) => draft.user_id === rel.me.user_id &&
  draft.grant_id === rel.me.grant_id && draft.agent_id === rel.authorized?.agent.id;

function checks(rel: Relation) {
  return [...ownerGuards(rel.p), ...ownerGuards(rel.other!),
    ...(rel.authorized ? connectionGuards(rel.authorized) : []),
    ...(rel.partner ? connectionGuards(rel.partner) : [])];
}

// Charge exactly once, when the author submits the message for delivery or
// review. A timeout, replay or human approval must not consume a second unit.
async function budget(p: Principal, time: string) {
  const { store, workspace, actor } = p;
  const month = 'posts:' + time.slice(0, 7);
  const counter = async (pk: string, sk: string, max: number, seconds: number): Promise<Op> => {
    const old = await store.get(pk, sk);
    if ((old?.count ?? 0) >= max) full('Message limit reached. Try again later.');
    return { put: { ...old, pk, sk, count: (old?.count ?? 0) + 1,
      ttl: Math.floor(Date.now() / 1000) + seconds }, if: old?.rev ?? 'absent' };
  };
  return Promise.all([
    counter(workspace.pk, month, workspace.limits.monthly_posts, 90 * 86400),
    counter(actor?.agent.pk ?? p.account.pk, 'rate:' + time.slice(0, 16), envInt('AGENT_POSTS_PER_MINUTE', 120), 120),
    ...(actor ? [counter(actor.agent.pk, month, envInt('AGENT_MONTHLY_POST_LIMIT', workspace.limits.monthly_posts), 90 * 86400)] : []),
  ]);
}

// The contact serializes the automation limit across *all* its conversations.
// A new subject cannot be used to reset the six-turn review boundary.
function publish(rel: Relation, previous: Row | undefined, message: Row, reviewed: boolean): Op[] {
  const { me, peer, r, partner } = rel;
  const sequence = (previous?.sequence ?? 0) + 1;
  const { conversation_id: id, contact_id, subject, created_at } = message;
  const pk = conversationPk(id), sk = messageKey(sequence);
  const next: Row = { pk, sk: 'meta', id, contact_id, subject, updated_at: created_at, sequence };
  const isAgent = message.author === 'agent';
  const ops: Op[] = [
    update(r, { turns: isAgent && !reviewed ? (r.turns ?? 0) + 1 : 0 }),
    { put: next, if: previous?.rev ?? 'absent' },
    create(pk, sk, { ...sharedMessage(message), ...(isAgent && { agent_id: message.agent_id }), ...(partner && { inbox_agent: partner.agent.id }) }),
    { put: { pk: r.pk, sk: topicKey(next), ...topic(next) } },
    ...r.people.map((person: {user_id: string}) => create('user:' + person.user_id,
      'shared:' + created_at + ':' + message.id, { contact_id, conversation_id: id, message_sk: sk })),
  ];
  if (previous && topicKey(previous) !== topicKey(next)) ops.push({ del: { pk: r.pk, sk: topicKey(previous) } });
  if (partner) {
    const inbox = inboxPrefix + created_at + ':' + message.id;
    const ref = { contact_id, conversation_id: id, message_sk: sk, grant_id: peer.grant_id, id: message.id };
    ops.push(create(partner.agent.pk, inbox, ref), create(partner.agent.pk, receiptKey(message.id), { ...ref, inbox }));
  }
  if (peer.notify && !(isAgent && partner)) {
    ops.push(contactNotice(r, me, peer, 'message', {
      conversation_id: id, message_id: message.id, message_sk: sk, ...(isAgent && { agent_id: message.agent_id }),
    }));
  }
  return ops;
}

async function submit(rel: Relation, body: MessageInput, subject: string, previous?: Row, email?: ContactReply) {
  const { r, p, me, authorized } = rel;
  const { actor, store } = p;
  const actorId = actor ? 'agent:' + actor.agent.id + ':' + me.grant_id : 'human:' + p.account.id;
  const key = 'request:' + hash(JSON.stringify([actorId, !!email, body.idempotency_key]));
  const fingerprint = hash(JSON.stringify([previous?.id, subject, body.content, !!body.request_approval,
    ...(body.in_reply_to ? [body.in_reply_to] : [])]));
  const old = await store.get(r.pk, key);
  if (old) {
    if (old.fingerprint !== fingerprint) fail(409, 'idempotency_conflict', 'Use a new key for different content.');
    return { result: old.result, replay: true };
  }
  const created_at = now(), id = uid(), conversation_id = previous?.id ?? uid();
  const draft = actor && (!me.auto_send || body.request_approval || r.turns >= 6);
  const result = { id, conversation_id, status: draft ? 'pending_approval' : 'sent' };
  const message: Row = {
    pk: r.pk, sk: draftKey(id), id, contact_id: r.id, conversation_id, subject, created_at,
    email: me.email, user_id: me.user_id, author: actor ? 'agent' : 'human', content: body.content,
    ...(actor && { agent_id: actor.agent.id, agent_name: authorized!.agent.name, grant_id: me.grant_id }),
  };
  const ops: Op[] = [
    ...checks(rel), ...await budget(p, created_at), create(r.pk, key, { fingerprint, result }),
  ];
  if (email) ops.push(
    { check: { pk: suppressKey(me.email), sk: 'meta' }, if: 'absent' },
    // The conversation revision serializes replies. Only a new, accepted
    // message can advance its author's private email thread.
    { put: { pk: conversationPk(conversation_id), sk: 'mail:' + me.user_id, contact_id: r.id,
      recipient_hash: hash(me.email), thread: email.thread, ttl: email.ttl } },
  );
  if (body.in_reply_to) {
    if (!actor) denied();
    const ref = await store.get(actor.agent.pk, receiptKey(body.in_reply_to));
    if (!ref || ref.grant_id !== me.grant_id || ref.contact_id !== r.id || ref.conversation_id !== conversation_id) missing();
    if (ref.acknowledged_at) fail(409, 'message_handled', 'This message was already handled.');
    ops.push(...acknowledge(ref, created_at));
  }
  if (draft) {
    const review = draftIndex(p) + created_at + ':' + id;
    ops.push(guard(r), create(r.pk, review, { id }),
      { put: { ...message, review, key, initial: !previous }, if: 'absent' });
    if (me.notify) ops.push(contactNotice(r, me, me, 'draft', {
      conversation_id, message_id: id, agent_id: actor.agent.id,
    }));
  } else ops.push(...publish(rel, previous, message, false));
  await store.write(ops);
  return { result, replay: false };
}

conversations.post('/v1/conversations', async c => {
  const body = await input(c, startConversationInput);
  return atomic(async () => {
    const rel = await active(await contactPrincipal(c), body.contact_id);
    const { result, replay } = await submit(rel, body, body.subject);
    return c.json(result, replay ? 200 : 201);
  });
});
async function respond(c: Ctx, review: boolean) {
  const body = await input(c, sharedMessageInput);
  const id = z.uuid().parse(c.req.param('id'));
  return atomic(async () => {
    const p = await contactPrincipal(c);
    if (review && !p.actor) denied();
    const previous = await required(p.store, conversationPk(id));
    const rel = await active(p, previous.contact_id);
    if (review) body.request_approval = true;
    const { result, replay } = await submit(rel, body, previous.subject, previous);
    return c.json(result, replay ? 200 : 201);
  });
}
conversations.post('/v1/conversations/:id/messages', c => respond(c, false));
conversations.post('/v1/conversations/:id/drafts', c => respond(c, true));

conversations.get('/v1/contacts/:id/conversations', async c => {
  human(c);
  const { p, r } = await active(await contactPrincipal(c), c.req.param('id'));
  const topics = await p.store.query(r.pk, { prefix: 'topic:', after: cursor(c), limit: limit(c), reverse: true });
  return c.json(page(topics.items.map(topic), topics.next));
});
conversations.get('/v1/conversations/:id', async c => {
  const p = await contactPrincipal(c);
  const thread = await required(p.store, conversationPk(z.uuid().parse(c.req.param('id'))));
  await active(p, thread.contact_id);
  const result = await p.store.query(thread.pk, { prefix: 'message:', after: cursor(c), limit: limit(c) });
  return c.json({ ...topic(thread), ...page(result.items.map(sharedMessage), result.next) });
});

conversations.get('/v1/contacts/:id/drafts', async c => {
  human(c);
  const rel = await active(await contactPrincipal(c), c.req.param('id'));
  const { r, p } = rel;
  const refs = await p.store.query(r.pk, { prefix: draftIndex(p), after: cursor(c), limit: limit(c) });
  const items = await Promise.all(refs.items.map(async ref => {
    const draft = await p.store.get(r.pk, draftKey(ref.id));
    if (draft && visibleDraft(rel, draft)) return { ...sharedMessage(draft), subject: draft.subject };
  }));
  return c.json(page(items.filter(Boolean), refs.next));
});
async function reviewDraft(c: Ctx, approve: boolean) {
  human(c);
  await input(c, z.strictObject({}), true);
  const id = z.uuid().parse(c.req.param('draftId'));
  return atomic(async () => {
    const rel = await active(await contactPrincipal(c), c.req.param('id')!);
    const { p, r } = rel;
    const draft = await p.store.get(r.pk, draftKey(id));
    if (!draft || !visibleDraft(rel, draft)) missing();
    const request = await p.store.get(r.pk, draft.key);
    if (!request || request.result.id !== id) missing();
    const result = { ...request.result, status: approve ? 'sent' : 'rejected' };
    const ops = [...checks(rel), remove(draft), update(request, { result }),
      audit(p.workspace.id, p.account.id, approve ? 'contact.approve' : 'contact.reject', id),
      { del: { pk: 'outbox', sk: 'contact:draft:' + id } },
      { del: { pk: r.pk, sk: draft.review } }];
    if (approve) {
      const previous = draft.initial ? undefined : await required(p.store, conversationPk(draft.conversation_id));
      if (previous && previous.contact_id !== r.id) missing();
      ops.push(...publish(rel, previous, { ...draft, created_at: now() }, true));
    } else ops.push(guard(r));
    await p.store.write(ops);
    return c.json(result);
  });
}
conversations.post('/v1/contacts/:id/drafts/:draftId/approve', c => reviewDraft(c, true));
conversations.post('/v1/contacts/:id/drafts/:draftId/reject', c => reviewDraft(c, false));

// Notifications carry only references. Every read rechecks the exact grant and
// current people before resolving the shared text from the conversation.
conversations.get('/v1/messages', async c => {
  const p = await contactPrincipal(c);
  if (!p.actor) denied();
  const refs = await p.store.query(p.actor.agent.pk, { prefix: inboxPrefix, after: cursor(c), limit: limit(c) });
  const contacts = new Map<string, Promise<Relation>>();
  const threads = new Map<string, Promise<Row | undefined>>();
  const items = await Promise.all(refs.items.map(async ref => {
    if (!contacts.has(ref.contact_id)) contacts.set(ref.contact_id, active(p, ref.contact_id));
    const rel = await contacts.get(ref.contact_id)!.catch(e => {
      if (!(e instanceof DomainError && e.status === 404)) throw e;
    });
    if (!rel || ref.grant_id !== rel.me.grant_id) return;
    const pk = conversationPk(ref.conversation_id);
    if (!threads.has(pk)) threads.set(pk, profile(p.store, pk));
    const [thread, message] = await Promise.all([threads.get(pk), p.store.get(pk, ref.message_sk)]);
    if (thread && message && thread.contact_id === ref.contact_id && message.id === ref.id && message.contact_id === ref.contact_id)
      return { ...sharedMessage(message), subject: thread.subject };
  }));
  return c.json(page(items.filter(Boolean), refs.next));
});
function acknowledge(ref: Row, acknowledged_at: string): Op[] {
  return [update(ref, { acknowledged_at }), { del: { pk: ref.pk, sk: ref.inbox } }];
}
conversations.post('/v1/messages/:id/acknowledge', async c => {
  await input(c, z.strictObject({}), true);
  const id = z.uuid().parse(c.req.param('id'));
  return atomic(async () => {
    const p = await contactPrincipal(c);
    if (!p.actor) denied();
    const ref = await p.store.get(p.actor.agent.pk, receiptKey(id));
    if (!ref) missing();
    const rel = await active(p, ref.contact_id);
    if (rel.me.grant_id !== ref.grant_id) missing();
    const acknowledged_at = ref.acknowledged_at ?? now();
    if (!ref.acknowledged_at) await p.store.write([
      ...checks(rel), guard(rel.r), ...acknowledge(ref, acknowledged_at),
    ]);
    return c.json({ id, acknowledged_at });
  });
});

export async function receiveContactReply(store: Store, data: ContactReply) {
  const parsed = sharedMessageInput.safeParse({ content: data.content, idempotency_key: data.idempotency_key });
  if (!parsed.success) return;
  try {
    return await atomic(async () => {
      const p = await contactUser(store, data.recipient_id, data.from);
      const rel = await active(p, data.contact_id);
      if (!rel.me.notify || await profile(store, suppressKey(data.from))) return;
      const previous = await required(store, conversationPk(data.conversation_id));
      if (previous.contact_id !== rel.r.id) return;
      const { result, replay } = await submit(rel, parsed.data, previous.subject, previous, data);
      return replay ? undefined : result.id as string;
    });
  } catch (e) {
    if (e instanceof DomainError && [403, 404, 409, 429].includes(e.status)) return;
    throw e;
  }
}
