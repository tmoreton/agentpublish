import { Hono } from 'hono';
import { z } from 'zod';
import { emailField } from './auth.js';
import { origin } from './delivery-format.js';
import type { ContactReply } from './contact-mail.js';
import type { Env } from './env.js';
import type { Op, Row, Store } from './store.js';
import {
  active, contactPk, contactNotice, contactPrincipal, contactUser, ownerGuards, connectionGuards,
  disconnect, emailOpening, emailThreadGrant, emailThreadIndexes, relation, type Principal, type Relation,
} from './contacts.js';
import {
  atomic, audit, bearer, create, cursor, denied, DomainError, emailRepliesAvailable, envInt, fail, full, guard, hash, human, input,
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
export const emailConversationInput = messageInput.omit({ request_approval: true }).extend({
  email: emailField, subject: startConversationInput.shape.subject,
});
const ownerEmailInput = emailConversationInput.extend({
  agent_id: z.uuid(), auto_send: z.boolean().default(false), notify: z.boolean().default(true),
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

function checks(rel: Relation, grantThread = false) {
  const ops = [...ownerGuards(rel.p), ...(rel.other ? ownerGuards(rel.other) : []),
    ...(rel.partner ? connectionGuards(rel.partner) : [])];
  if (grantThread) {
    const a = rel.authorized;
    if (!a) missing();
    // The conditional update replaces the guard on this agent.
    ops.push(emailThreadGrant(a.agent, true), guard(a.key), guard(a.credential));
  } else if (rel.authorized) ops.push(...connectionGuards(rel.authorized));
  return ops;
}

async function canEmailGuest(rel: Relation, opening: boolean): Promise<Op> {
  const { p, r, peer, authorized } = rel;
  if (!emailRepliesAvailable()) fail(409, 'replies_unavailable', 'Email replies are unavailable.');
  if (!authorized || !peer.guest_id) missing();
  if (!opening) {
    const route = await p.store.get(conversationPk(r.conversation_id), 'mail:' + peer.guest_id);
    if (r.email_state !== 'replied' || route?.contact_id !== r.id ||
        route?.recipient_hash !== hash(peer.email) || !(route?.ttl * 1000 > Date.now()))
      fail(409, 'reply_required', 'Wait for a reply from this address before sending another message.');
  }
  const pk = suppressKey(peer.email);
  if (await profile(p.store, pk)) fail(409, 'recipient_unavailable', 'Delivery to this address is paused.');
  return { check: { pk, sk: 'meta' }, if: 'absent' };
}

// Charge exactly once, when the author submits the message for delivery or
// review. A timeout, replay or human approval must not consume a second unit.
async function budget(p: Principal, time: string, opening: boolean) {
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
    // Match the contact invitation limit. Count an opening only once, even
    // on a timeout followed by a retry or a separate approval request.
    ...(opening ? [counter(p.account.pk, 'email-openings:' + time.slice(0, 13), 20, 7200)] : []),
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
    { put: { ...r, turns: isAgent && !reviewed ? (r.turns ?? 0) + 1 : 0 }, if: r.rev ?? 'absent' },
    { put: next, if: previous?.rev ?? 'absent' },
    create(pk, sk, { ...sharedMessage(message), ...(isAgent && { agent_id: message.agent_id }), ...(partner && { inbox_agent: partner.agent.id }) }),
    { put: { pk: r.pk, sk: topicKey(next), ...topic(next) } },
  ];
  for (const person of r.people) {
    if (person.user_id) ops.push(create('user:' + person.user_id,
      'shared:' + created_at + ':' + message.id, { contact_id, conversation_id: id, message_sk: sk }));
  }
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

type Opening = { key: string; fingerprint: string };
async function submit(rel: Relation, body: MessageInput, subject: string, previous?: Row,
  options: { email?: ContactReply; opening?: Opening } = {}) {
  const { email, opening } = options;
  const { r, p, me, authorized } = rel;
  const { actor, store } = p;
  if (r.email_only && !opening) {
    if (previous?.id !== r.conversation_id) denied();
    if (actor && !body.in_reply_to)
      fail(400, 'reply_required', 'Provide the incoming message ID as in_reply_to.');
  }
  const actorId = actor ? 'agent:' + actor.agent.id + ':' + me.grant_id
    : me.guest_id ? 'guest:' + me.guest_id : 'human:' + p.account.id;
  const key = opening?.key ?? 'request:' + hash(JSON.stringify([actorId, !!email, body.idempotency_key]));
  const fingerprint = opening?.fingerprint ?? hash(JSON.stringify([previous?.id, subject, body.content, !!body.request_approval,
    ...(body.in_reply_to ? [body.in_reply_to] : [])]));
  const requestPk = opening ? p.workspace.pk : r.pk;
  const old = await store.get(requestPk, key);
  if (old) {
    if (old.fingerprint !== fingerprint) fail(409, 'idempotency_conflict', 'Use a new key for different content.');
    return { result: old.result, replay: true };
  }
  const created_at = now(), id = uid(), conversation_id = previous?.id ?? r.conversation_id ?? uid();
  const draft = actor && (!!opening || !me.auto_send || body.request_approval || r.turns >= 6);
  const result = { id, conversation_id, status: draft ? 'pending_approval' : 'sent',
    ...(opening && { contact_id: r.id, review_url: origin() + '/dashboard/?view=contacts&contact=' + r.id }) };
  const message: Row = {
    pk: r.pk, sk: draftKey(id), id, contact_id: r.id, conversation_id, subject, created_at,
    email: me.email, user_id: me.user_id, author: actor ? 'agent' : 'human', content: body.content,
    ...(actor && { agent_id: actor.agent.id, agent_name: authorized!.agent.name, grant_id: me.grant_id }),
  };
  const ops: Op[] = [
    ...checks(rel, !!opening && !actor), ...await budget(p, created_at, !!opening), create(requestPk, key, { fingerprint, result }),
  ];
  if (opening) ops.push(...emailThreadIndexes(p, r), audit(p.workspace.id, actor?.agent.id ?? p.account.id,
    actor ? 'email.propose' : 'email.start', r.id));
  if (r.email_only && !email && !(opening && draft)) ops.push(await canEmailGuest(rel, !!opening));
  if (email) ops.push(
    { check: { pk: suppressKey(me.email), sk: 'meta' }, if: 'absent' },
    // The conversation revision serializes replies. Only a new, accepted
    // message can advance its author's private email thread.
    { put: { pk: conversationPk(conversation_id), sk: 'mail:' + (me.guest_id ?? me.user_id), contact_id: r.id,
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
    ops.push(opening ? { put: r, if: 'absent' } : guard(r), create(r.pk, review, { id }),
      { put: { ...message, review, key, initial: !previous }, if: 'absent' });
    if (me.notify) ops.push(contactNotice(r, me, me, 'draft', {
      conversation_id, message_id: id, agent_id: actor.agent.id,
    }));
  } else ops.push(...publish(rel, previous, message, false));
  await store.write(ops);
  return { result, replay: false };
}

// The owner can send the opening or review a proposal. A personal agent
// cannot turn its existing owner-mail permission into third-party delivery.
conversations.post('/v1/email-conversations', async c => {
  if (!emailRepliesAvailable()) fail(409, 'replies_unavailable', 'Email replies are unavailable.');
  const agentRequest = await bearer(c);
  const body = agentRequest ? await input(c, emailConversationInput) : await input(c, ownerEmailInput);
  return atomic(async () => {
    const p = await contactPrincipal(c);
    const { email, subject } = body;
    if (email === p.account.email) fail(400, 'self_invite', 'Choose another person.');
    const agent_id = p.actor?.agent.id ?? ('agent_id' in body && body.agent_id);
    if (!agent_id) denied();
    const id = uid();
    const r: Row = {
      pk: contactPk(id), sk: 'meta', id, status: 'active', created_at: now(), email_only: true,
      email_state: p.actor ? 'draft' : 'waiting', subject, conversation_id: uid(),
      people: [
        { email: p.account.email, user_id: p.account.id, workspace_id: p.workspace.id, agent_id, grant_id: uid(),
          notify: 'notify' in body ? body.notify : true, auto_send: !p.actor && 'auto_send' in body && body.auto_send },
        { email, guest_id: uid(), email_content: true, notify: true },
      ],
    };
    const rel = await emailOpening(p, r);
    const opening = {
      key: 'email-opening:' + hash(JSON.stringify([p.actor ? 'agent' : 'human',
        p.actor?.agent.id ?? p.account.id, body.idempotency_key])),
      fingerprint: hash(JSON.stringify([email, agent_id, subject, body.content, r.people[0].notify, r.people[0].auto_send])),
    };
    const { result, replay } = await submit(rel, body, subject, undefined, { opening });
    return c.json(result, replay ? 200 : 201);
  });
});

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
    if (rel.r.email_only && rel.r.email_state !== 'replied')
      fail(409, 'reply_required', 'Wait for a reply before sending another message.');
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
  const { auto_send } = await input(c, z.strictObject({ auto_send: z.boolean().optional() }), true);
  const id = z.uuid().parse(c.req.param('draftId'));
  return atomic(async () => {
    const rel = await active(await contactPrincipal(c), c.req.param('id')!);
    const { p, r } = rel;
    const draft = await p.store.get(r.pk, draftKey(id));
    if (!draft || !visibleDraft(rel, draft)) missing();
    const opening = r.email_only && draft.initial;
    if (auto_send !== undefined && (!opening || !approve)) fail(400, 'invalid_input', 'Only an opening approval can enable automatic replies.');
    if (r.email_only && (r.conversation_id !== draft.conversation_id ||
        r.email_state !== (opening ? 'draft' : 'replied'))) missing();
    const request = await p.store.get(opening ? p.workspace.pk : r.pk, draft.key);
    if (!request || request.result.id !== id) missing();
    const result = { ...request.result, status: approve ? 'sent' : 'rejected' };
    const ops = [...checks(rel, opening && approve), remove(draft), update(request, { result }),
      audit(p.workspace.id, p.account.id, approve ? 'contact.approve' : 'contact.reject', id),
      { del: { pk: 'outbox', sk: 'contact:draft:' + id } },
      { del: { pk: r.pk, sk: draft.review } }];
    if (approve) {
      if (r.email_only) ops.push(await canEmailGuest(rel, opening));
      if (opening) {
        r.email_state = 'waiting';
        rel.me.auto_send = auto_send ?? false;
      }
      const previous = draft.initial ? undefined : await required(p.store, conversationPk(draft.conversation_id));
      if (previous && previous.contact_id !== r.id) missing();
      ops.push(...publish(rel, previous, { ...draft, created_at: now() }, true));
    } else ops.push(opening ? update(r, { email_state: 'rejected' }) : guard(r));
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
      const contact = await required(store, contactPk(data.contact_id));
      if (contact.email_only) return receiveGuestReply(store, contact, data, parsed.data);
      const p = await contactUser(store, data.recipient_id, data.from);
      const rel = await active(p, data.contact_id);
      if (!rel.me.notify || await profile(store, suppressKey(data.from))) return;
      const previous = await required(store, conversationPk(data.conversation_id));
      if (previous.contact_id !== rel.r.id) return;
      const { result, replay } = await submit(rel, parsed.data, previous.subject, previous, { email: data });
      return replay ? undefined : result.id as string;
    });
  } catch (e) {
    if (e instanceof DomainError && [403, 404, 409, 429].includes(e.status)) return;
    throw e;
  }
}

// SES matched the sender to an actual delivery. Recheck the thread and
// nominated agent in the transaction that grants access and publishes the reply.
async function receiveGuestReply(store: Store, r: Row, data: ContactReply, body: MessageInput) {
  const [owner, guest] = r.people;
  if (r.status !== 'active' || !['waiting', 'replied'].includes(r.email_state) ||
      r.conversation_id !== data.conversation_id || guest.guest_id !== data.recipient_id ||
      guest.email !== data.from || !(data.ttl * 1000 > Date.now()) || !emailRepliesAvailable() ||
      await profile(store, suppressKey(data.from))) return;
  const p = await contactUser(store, owner.user_id, owner.email);
  const rel = await relation(p, r);
  if (/^(stop|unsubscribe)[.!]?$/i.test(body.content.trim())) {
    await disconnect(store, r, ownerGuards(p));
    return;
  }
  if (!rel.authorized) return;
  const previous = await required(store, conversationPk(data.conversation_id));
  if (previous.contact_id !== r.id) return;
  const incoming = { ...rel, me: rel.peer, peer: rel.me, authorized: undefined, partner: rel.authorized,
    r: { ...r, email_state: 'replied' } };
  const { result, replay } = await submit(incoming, body, previous.subject, previous, { email: data });
  return replay ? undefined : result.id as string;
}
