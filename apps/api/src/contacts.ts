import { Hono } from 'hono';
import { z } from 'zod';
import { emailField, rateLimit } from './auth.js';
import type { Env } from './env.js';
import type { Op, Row, Store } from './store.js';
import {
  agentPk, atomic, audit, bearer, channelPk, contactScope, create, cursor, denied, DomainError, emailRepliesAvailable, fail, full, guard,
  hash, human, input, limit, missing, now, originalConnection, page, profile, provisionUser, remove,
  required, scope, uid, update, userPk, wsPk, type Ctx,
} from './model.js';

export const contacts = new Hono<Env>();
export const contactPk = (id: string) => 'contact:' + id;
export const contactIndex = (email: string) => 'contacts:' + hash(email);
const pair = (a: string, b: string) => 'contact-pair:' + hash(JSON.stringify([a, b].sort()));
const indexKey = (r: Row) => 'contact:' + r.created_at + ':' + r.id;
const current = (r: Row) => r.status === 'active' || (r.status === 'pending' && r.ttl * 1000 > Date.now());
type Person = {
  email: string; user_id?: string; guest_id?: string; workspace_id?: string; notify: boolean; email_content?: boolean;
  agent_id?: string | null; approve_agent_id?: string | null; auto_send?: boolean; grant_id?: string | null;
};
export type Connection = { agent: Row; key: Row; credential: Row };
export type Principal = {
  store: Store; account: Row; workspace: Row; member: Row; channel: Row;
  actor?: { agent: Row; key: Row };
};

export async function contactUser(store: Store, id: string, email: string): Promise<Principal> {
  const account = await required(store, userPk(id));
  if (account.email !== email || !account.personal_channel_id) missing();
  const [workspace, member, channel] = await Promise.all([
    required(store, wsPk(account.workspace_id)), store.get(wsPk(account.workspace_id), 'member:' + id),
    required(store, channelPk(account.personal_channel_id)),
  ]);
  if (member?.role !== 'owner' || workspace.personal_channel_id !== channel.id ||
      channel.workspace_id !== workspace.id || channel.purpose !== 'personal_inbox' ||
      channel.visibility !== 'private' || channel.owner_id !== id) missing();
  return { store, account, workspace, member, channel };
}

export async function contactPrincipal(c: Ctx): Promise<Principal> {
  const store = c.get('store'), actor = await bearer(c);
  if (actor) {
    const proposing = c.req.method === 'POST' && c.req.path === '/v1/email-conversations';
    scope(actor.key, proposing ? 'email:send:personal' : contactScope);
    const channel = await required(store, channelPk(actor.workspace.personal_channel_id));
    const account = await required(store, userPk(channel.owner_id));
    const principal = await contactUser(store, account.id, account.email);
    if (principal.workspace.id !== actor.workspace.id || !originalConnection(actor.agent, actor.key) ||
        actor.agent.channel_ids.length !== 1 || actor.agent.channel_ids[0] !== principal.channel.id) denied();
    return { ...principal, actor };
  }
  const user = human(c);
  await provisionUser(store, user);
  const principal = await contactUser(store, user.id, user.email.toLowerCase());
  const workspace = c.req.header('X-Workspace-Id');
  if (workspace && workspace !== principal.workspace.id) denied();
  return principal;
}

export const ownerGuards = (p: Principal) => [p.account, p.workspace, p.member, p.channel].map(guard);
export const connectionGuards = (a: Connection) => [a.agent, a.key, a.credential].map(guard);

async function connection(p: Principal, id?: string | null): Promise<Connection | undefined> {
  if (!id) return;
  const agent = await profile(p.store, agentPk(id));
  if (!agent?.connection_key_id || agent.workspace_id !== p.workspace.id ||
      agent.channel_ids.length !== 1 || agent.channel_ids[0] !== p.channel.id) return;
  const credential = await p.store.get(agent.pk, 'cred:' + agent.connection_key_id);
  if (!credential || !originalConnection(agent, credential)) return;
  const key = await profile(p.store, 'key:' + credential.credential_hash);
  if (key && originalConnection(agent, key)) return { agent, key, credential };
}
const agentSummary = (a?: Connection) => a && ({ id: a.agent.id as string, name: a.agent.name as string });

function side(r: Row, p: Principal): number {
  return (r.people as Person[]).findIndex((person, index) => person.email === p.account.email &&
    ((r.status === 'pending' && index === 1) ||
      (person.user_id === p.account.id && person.workspace_id === p.workspace.id)));
}

// Resolve both sides from the stored personal workspaces on every request.
// Agent permissions are bilateral, and do not follow a changed agent selection.
export async function relation(p: Principal, r: Row) {
  const index = side(r, p);
  if (index < 0 || !current(r) || (p.actor && r.status !== 'active')) missing();
  const me: Person = r.people[index], peer: Person = r.people[1 - index];
  // An email guest has no account, contact index or authority over any other topic.
  if (r.email_only && (index !== 0 || !peer.guest_id || peer.user_id || !r.conversation_id ||
      (p.actor && r.email_state !== 'replied'))) missing();
  const other = peer.user_id && await contactUser(p.store, peer.user_id, peer.email);
  if (other && other.workspace.id !== peer.workspace_id) missing();
  const [own, theirs] = await Promise.all([connection(p, me.agent_id), other ? connection(other, peer.agent_id) : undefined]);
  const authorized = own && (r.email_only || peer.approve_agent_id === me.agent_id) ? own : undefined;
  const partner = theirs && me.approve_agent_id === peer.agent_id ? theirs : undefined;
  if (p.actor && (!authorized || p.actor.agent.id !== authorized.agent.id ||
      p.actor.agent.contact_epoch !== authorized.agent.contact_epoch || p.actor.key.pk !== authorized.key.pk)) missing();
  return { p, r, index, me, peer, other: other || undefined, own, theirs, authorized, partner };
}
export type Relation = Awaited<ReturnType<typeof relation>>;
// Build a new, owner-controlled thread without granting the proposing agent
// access to any stored conversation or to the address as a contact.
export async function emailOpening(p: Principal, r: Row): Promise<Relation> {
  const [me, peer] = r.people;
  const own = await connection(p, me.agent_id);
  if (!own || (p.actor && (p.actor.agent.id !== own.agent.id || p.actor.key.pk !== own.key.pk))) missing();
  return { p, r, index: 0, me, peer, other: undefined, own, theirs: undefined, authorized: own, partner: undefined };
}

export async function active(p: Principal, id: string) {
  const r = await required(p.store, contactPk(z.uuid().parse(id)));
  if (r.status !== 'active') missing();
  const rel = await relation(p, r);
  if (!rel.other && !r.email_only) missing();
  return rel;
}

function present({ p, r, index, me, peer, own, theirs, authorized, partner }: Relation) {
  const common = { id: r.id, email: peer.email, auto_send: !!me.auto_send };
  if (p.actor) return { ...common, peer_agent: agentSummary(partner) };
  return {
    ...(r.email_only && { email_only: true, email_state: r.email_state, subject: r.subject, conversation_id: r.conversation_id }),
    ...common, direction: index === 0 ? 'outgoing' : 'incoming', status: r.status,
    created_at: r.created_at, ...(r.status === 'pending' && { expires_at: r.expires_at }),
    agent: agentSummary(own), peer_agent: agentSummary(theirs),
    agent_approved: !!authorized && (!r.email_only || r.email_state === 'replied'),
    peer_agent_approved: !!partner, notify: me.notify, email_content: !!me.email_content,
  };
}

contacts.get('/v1/contacts', async c => {
  const p = await contactPrincipal(c);
  const refs = await p.store.query(p.actor ? p.actor.agent.pk : contactIndex(p.account.email),
    { prefix: 'contact:', after: cursor(c), limit: limit(c), reverse: true });
  const items = await Promise.all(refs.items.map(async ref => {
    const r = await profile(p.store, contactPk(ref.contact_id));
    if (!r || !current(r) || side(r, p) < 0) return;
    if (p.actor && (r.email_only || r.people[side(r, p)].agent_id !== p.actor.agent.id)) return;
    try {
      return present(await relation(p, r));
    } catch (error) {
      // A departing peer must not make the rest of the directory unavailable.
      if (!(error instanceof DomainError && error.status === 404)) throw error;
    }
  }));
  if (p.actor) return c.json(page(items.filter(Boolean), refs.next));
  const agents = [];
  let after: string | undefined;
  do {
    const result = await p.store.query(p.workspace.pk, { prefix: 'agent:', after, limit: 50 });
    const batch = await Promise.all(result.items.map(ref => connection(p, ref.agent_id)));
    agents.push(...batch.map(agentSummary).filter(Boolean));
    after = result.next;
  } while (after);
  return c.json({ ...page(items.filter(Boolean), refs.next), agents, email_replies_available: emailRepliesAvailable() });
});

export function contactNotice(r: Row, from: Person, to: Person, notice: 'invitation' | 'message' | 'draft',
  fields?: { message_id: string; conversation_id: string; agent_id?: string; message_sk?: string }): Op {
  const recipient_id = to.user_id ?? to.guest_id;
  const key = 'contact:' + notice + ':' + (fields?.message_id ?? r.id);
  return create('outbox', key, {
    kind: 'contact', notice, contact_id: r.id, workspace_id: from.workspace_id ?? to.workspace_id,
    ...(notice === 'message' && to.email_content && { email_content: true }),
    email: to.email, sender_email: from.email, ...fields, ...(recipient_id && { recipient_id }),
    created_at: now(), ttl: r.ttl ?? Math.floor(Date.now() / 1000) + 7 * 86400,
  });
}

const contactPreferences = {
  notify: z.boolean().default(true), email_content: z.boolean().default(false), auto_send: z.boolean().default(false),
};
function checkAutomaticSending(agent: string | null | undefined, enabled: boolean) {
  if (!agent && enabled) fail(400, 'select_agent', 'Select an agent to enable automatic sending.');
}

contacts.post('/v1/contacts', async c => {
  const user = human(c), store = c.get('store');
  const { email, agent_id, ...preferences } = await input(c, z.strictObject({
    email: emailField, agent_id: z.uuid().nullish(), ...contactPreferences,
  }));
  checkAutomaticSending(agent_id, preferences.auto_send);
  if (email === user.email.toLowerCase()) fail(400, 'self_invite', 'Invite another person.');
  await rateLimit(store, 'contact-invite:' + user.id, 20, 3600);
  return atomic(async () => {
    const p = await contactPrincipal(c);
    const selected = await connection(p, agent_id);
    if (agent_id && !selected) missing();
    const id = uid(), created_at = now(), ttl = Math.floor(Date.now() / 1000) + 7 * 86400;
    const pairKey = pair(p.account.email, email), budgetKey = 'invite-quota:' + created_at.slice(0, 7);
    const [existing, usage] = await Promise.all([
      profile(store, pairKey), store.get(p.workspace.pk, budgetKey),
    ]);
    if (existing && (!existing.ttl || existing.ttl * 1000 > Date.now()))
      fail(409, 'existing_contact', 'A contact or invitation already exists for this address.');
    if ((usage?.count ?? 0) >= p.workspace.limits.monthly_emails) full('Monthly invitation allowance reached.');
    const people: Person[] = [
      { email: p.account.email, user_id: user.id, workspace_id: p.workspace.id, ...preferences, agent_id: agent_id ?? null },
      { email, notify: true },
    ];
    const contact: Row = { pk: contactPk(id), sk: 'meta', id, created_at, status: 'pending',
      people, ttl, expires_at: new Date(ttl * 1000).toISOString() };
    const ref = { contact_id: id, ttl };
    await store.write([
      ...ownerGuards(p), ...(selected ? connectionGuards(selected) : []), { put: contact, if: 'absent' },
      { put: { pk: pairKey, sk: 'meta', ...ref }, if: existing?.rev ?? 'absent' },
      ...people.map(person => create(contactIndex(person.email), indexKey(contact), ref)),
      create(p.workspace.pk, contact.pk, ref),
      { put: { pk: p.workspace.pk, sk: budgetKey, count: (usage?.count ?? 0) + 1,
        ttl: Math.floor(Date.now() / 1000) + 40 * 86400 }, if: usage?.rev ?? 'absent' },
      create('contact-signup:' + hash(email), indexKey(contact), ref),
      contactNotice(contact, people[0], people[1], 'invitation'),
      audit(p.workspace.id, user.id, 'contact.invite', id),
    ]);
    return c.json(present(await relation(p, contact)), 201);
  });
});

contacts.post('/v1/contacts/:id/accept', async c => {
  human(c);
  const { agent_id, approve_agent_id, ...preferences } = await input(c, z.strictObject({
    agent_id: z.uuid().nullish(), approve_agent_id: z.uuid().nullish(), ...contactPreferences,
  }), true);
  checkAutomaticSending(agent_id, preferences.auto_send);
  return atomic(async () => {
    const p = await contactPrincipal(c), store = p.store;
    const r = await required(store, contactPk(z.uuid().parse(c.req.param('id'))));
    if (r.status !== 'pending' || side(r, p) !== 1) missing();
    const { other, peer, me, theirs } = await relation(p, r);
    if (!other) missing();
    const selected = await connection(p, agent_id);
    if (agent_id && !selected) missing();
    if (approve_agent_id && theirs?.agent.id !== approve_agent_id)
      fail(409, 'agent_changed', 'The requested agent is unavailable. Refresh the invitation.');
    const { ttl, expires_at, ...rest } = r;
    const accepted = { ...rest, status: 'active', accepted_at: now(), people: [
      { ...peer }, { ...me, ...preferences, user_id: p.account.id, workspace_id: p.workspace.id,
        agent_id: agent_id ?? null, approve_agent_id: approve_agent_id ?? null },
    ] };
    const consent = await grants(store, r, accepted);
    guardSelections(consent, selected, approve_agent_id ? theirs : undefined);
    const ref = { contact_id: r.id };
    const pairRecord = await required(store, pair(peer.email, me.email));
    if (pairRecord.contact_id !== r.id) missing();
    await store.write([
      ...ownerGuards(p), ...ownerGuards(other), ...consent, { put: accepted, if: r.rev },
      { put: { pk: pairRecord.pk, sk: 'meta', ...ref }, if: pairRecord.rev },
      ...accepted.people.map(person => ({ put: { pk: contactIndex(person.email), sk: indexKey(r), ...ref } })),
      { put: { pk: other.workspace.pk, sk: r.pk, ...ref } }, create(p.workspace.pk, r.pk, ref),
      { del: { pk: 'contact-signup:' + hash(me.email), sk: indexKey(r) } },
      audit(p.workspace.id, p.account.id, 'contact.accept', r.id),
    ]);
    return c.json(present(await relation(p, accepted)));
  });
});

// Index only approved contacts under an agent. Each new bilateral grant gets
// a fresh ID so an old draft or pending inbox event cannot be replayed.
async function grants(store: Store, before: Row, after?: Row) {
  const ops: Op[] = [];
  for (const i of [0, 1]) {
    const old: Person = before.people[i], next: Person | undefined = after?.people[i];
    const agentId = next?.agent_id && next.agent_id === after?.people[1 - i].approve_agent_id
      ? next.agent_id : null;
    if (agentId && old.grant_id && old.agent_id === agentId) {
      // An OAuth grant issued for drafting cannot begin sending without review.
      if (next?.auto_send && !old.auto_send) {
        const agent = await required(store, agentPk(agentId));
        ops.push(update(agent, { contact_epoch: uid() }));
      }
      continue;
    }
    if (old.grant_id && old.agent_id) {
      const agent = await profile(store, agentPk(old.agent_id));
      ops.push({ del: { pk: agentPk(old.agent_id), sk: indexKey(before) } });
      if (agent) {
        const count = Math.max(0, (agent.contact_count ?? 1) - 1);
        ops.push(update(agent, { contact_count: count, contact_epoch: count ? uid() : null }));
      }
    }
    if (next) next.grant_id = null;
    if (next && agentId) {
      const agent = await required(store, agentPk(agentId));
      next.grant_id = uid();
      ops.push(update(agent, { contact_count: (agent.contact_count ?? 0) + 1, contact_epoch: uid() }),
        create(agent.pk, indexKey(before), { contact_id: before.id }));
    }
  }
  return ops;
}

// When the grant changes, its conditional update already guards the agent.
function guardSelections(ops: Op[], ...selections: (Connection | undefined)[]) {
  for (const a of selections) {
    if (!a) continue;
    if (!ops.some(op => 'put' in op && op.put.pk === a.agent.pk && op.put.sk === 'meta')) ops.push(guard(a.agent));
    ops.push(guard(a.key), guard(a.credential));
  }
}

contacts.put('/v1/contacts/:id/settings', async c => {
  human(c);
  const settings = await input(c, z.strictObject({
    agent_id: z.uuid().nullable(), approve_agent_id: z.uuid().nullable(),
    auto_send: z.boolean(), notify: z.boolean(), email_content: z.boolean().optional(),
  }));
  checkAutomaticSending(settings.agent_id, settings.auto_send);
  return atomic(async () => {
    const p = await contactPrincipal(c);
    const { r, index, me, other, theirs } = await active(p, c.req.param('id'));
    if (r.email_only) denied(); // The named agent and single destination are fixed for this thread.
    const selected = await connection(p, settings.agent_id);
    if (settings.agent_id && !selected) missing();
    if (settings.approve_agent_id && settings.approve_agent_id !== theirs?.agent.id)
      fail(409, 'agent_changed', 'The other person’s agent changed. Refresh and review it again.');
    const people = r.people.map((person: Person) => ({ ...person }));
    Object.assign(people[index], settings);
    if (settings.agent_id !== me.agent_id) people[1 - index].approve_agent_id = null;
    const next = { ...r, people };
    const ops = await grants(p.store, r, next);
    guardSelections(ops, selected, settings.approve_agent_id ? theirs : undefined);
    await p.store.write([
      ...ownerGuards(p), ...ownerGuards(other!), ...ops, update(r, { people }),
      audit(p.workspace.id, p.account.id, 'contact.settings', r.id),
    ]);
    return c.json(present(await relation(p, next)));
  });
});

// Only the owner gets a dashboard entry. No invitation, signup permission,
// pair record or reusable agent address-book entry is created.
export function emailThreadIndexes(p: Principal, r: Row) {
  return [
    create(contactIndex(p.account.email), indexKey(r), { contact_id: r.id }),
    create(p.workspace.pk, r.pk, { contact_id: r.id }),
  ];
}

export function emailThreadGrant(agent: Row, add: boolean) {
  const count = Math.max(0, (agent.contact_count ?? (add ? 0 : 1)) + (add ? 1 : -1));
  return update(agent, { contact_count: count, contact_epoch: count ? uid() : null });
}

export async function disconnect(store: Store, r: Row, ops: Op[] = []) {
  if (r.status === 'revoked') return;
  if (r.email_only) {
    const owner = r.people[0];
    const agent = await profile(store, agentPk(owner.agent_id));
    if (agent && ['waiting', 'replied'].includes(r.email_state)) ops.push(emailThreadGrant(agent, false));
    await store.write([...ops, update(r, { status: 'revoked', revoked_at: now() }),
      { del: { pk: contactIndex(owner.email), sk: indexKey(r) } }]);
    return;
  }
  const key = await profile(store, pair(r.people[0].email, r.people[1].email));
  if (key && key.contact_id === r.id) ops.push(remove(key));
  await store.write([
    ...ops, ...await grants(store, r),
    ...r.people.map((person: Person) => ({ del: { pk: contactIndex(person.email), sk: indexKey(r) } })),
    { del: { pk: 'contact-signup:' + hash(r.people[1].email), sk: indexKey(r) } },
    update(r, { status: 'revoked', revoked_at: now() }),
    { del: { pk: 'outbox', sk: 'contact:invitation:' + r.id } },
  ]);
}

contacts.delete('/v1/contacts/:id', async c => {
  human(c);
  return atomic(async () => {
    const p = await contactPrincipal(c);
    const r = await required(p.store, contactPk(z.uuid().parse(c.req.param('id'))));
    if (side(r, p) < 0 || !current(r)) missing();
    await disconnect(p.store, r, [...ownerGuards(p), audit(p.workspace.id, p.account.id, 'contact.remove', r.id)]);
    return c.body(null, 204);
  });
});
