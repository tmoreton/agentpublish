import { maxSessionDays } from './auth.js';
import { active, contactIndex, contactPk, contactUser, disconnect } from './contacts.js';
import { sharedMessage } from './conversations.js';
import { publicTurn } from './email-threads.js';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Env } from './env.js';
import type { Row, Store, Op } from './store.js';
import { deleteWorkspaceFiles } from './attachments.js';
import { deleteIdentity } from './auth-provider.js';
import { pendingKey } from './agent-connections.js';
import { removeSubscription } from './audience.js';
import { isPlatformAdmin } from './management.js';
import {
  agentPk,
  atomic,
  audit,
  channelPk,
  clean,
  create,
  cursor,
  DomainError,
  defaultLimits,
  denied,
  fail,
  guard,
  hash,
  human,
  input,
  limit,
  membership,
  missing,
  now,
  page,
  personalInbox,
  postPk,
  profile,
  remove,
  required,
  uid,
  update,
  userPk,
  wsPk,
} from './model.js';
export const administration = new Hono<Env>();

// Stream indexed partitions one page at a time. Every deletion step is replayable.
async function each(store: Store, pk: string, visit: (r: Row) => Promise<void>, prefix?: string) {
  let after: string | undefined;
  do {
    const result = await store.query(pk, { prefix, after, limit: 40 });
    for (const r of result.items) await visit(r);
    after = result.next;
  } while (after);
}
const erase = (pk: string, sk = 'meta'): Op => ({ del: { pk, sk } });
async function clearAgent(store: Store, id: string) {
  await each(store, agentPk(id), async (r) => {
    const ops = [erase(r.pk, r.sk)];
    if (r.sk.startsWith('cred:')) ops.push(erase('key:' + r.credential_hash));
    await store.write(ops);
  });
}
async function clearPost(store: Store, id: string) {
  await each(store, postPk(id), async (r) => {
    const ops = [erase(r.pk, r.sk)];
    if (r.sk.startsWith('reply:')) ops.push(erase(userPk(r.author_id), 'reply:' + r.id));
    await store.write(ops);
  });
  await store.write([erase('outbox', id)]);
}
async function clearChannel(store: Store, id: string) {
  await each(store, channelPk(id), async (r) => {
    const ops = [erase(r.pk, r.sk)];
    if (r.sk === 'meta') ops.push(erase('share:' + r.share_id));
    if (r.sk.startsWith('invite:'))
      ops.push(erase('invite:' + r.token_hash), erase('outbox', 'invite:' + r.id));
    if (r.sk.startsWith('sub:'))
      ops.push(
        erase('sub:' + r.id),
        erase(userPk(r.subscriber_id), 'sub:' + id),
        erase(userPk(r.subscriber_id), 'relationship:' + id),
      );
    await store.write(ops);
  });
}
// A contact belongs to both personal workspaces. Close it first to stop
// new writes, then erase its private drafts, history and delivery references.
async function clearContact(store: Store, id: string) {
  const pk = contactPk(id);
  const contact = await atomic(async () => {
    const current = await profile(store, pk);
    if (current) await disconnect(store, current);
    return current;
  });
  if (!contact) return;
  await each(store, pk, async ref => {
    if (ref.sk === 'meta') return;
    if (ref.sk.startsWith('topic:')) {
      await each(store, 'conversation:' + ref.id, async turn => {
        const ops: Op[] = [erase(turn.pk, turn.sk)];
        if (turn.sk.startsWith('message:')) {
          ops.push(erase('outbox', 'contact:message:' + turn.id));
          for (const person of contact.people) {
            if (!person.user_id) continue;
            ops.push(erase(userPk(person.user_id), 'shared:' + turn.created_at + ':' + turn.id));
          }
          if (turn.inbox_agent) {
            ops.push(erase(agentPk(turn.inbox_agent), 'contact-receipt:' + turn.id),
              erase(agentPk(turn.inbox_agent), 'contact-inbox:' + turn.created_at + ':' + turn.id));
          }
        }
        await store.write(ops);
      });
    }
    if (ref.sk.startsWith('draft:')) await store.write([erase('outbox', 'contact:draft:' + ref.id)]);
    await store.write([erase(pk, ref.sk)]);
  });
  await store.write([erase(pk), ...contact.people.filter((person: Row) => person.workspace_id)
    .map((person: Row) => erase(wsPk(person.workspace_id), pk))]);
}
async function destroyWorkspace(store: Store, id: string, owner: string, finalize: Op[] = []) {
  const pk = wsPk(id),
    workspace = await profile(store, pk),
    member = await store.get(pk, 'member:' + owner);
  if (!workspace || member?.role !== 'owner') missing();
  if (workspace.status !== 'deleting')
    await store.write([guard(member), update(workspace, { status: 'deleting' })]);
  await deleteWorkspaceFiles(store, id);
  await each(store, pk, async (r) => {
    if (r.sk === 'meta' || r.sk === member.sk) return;
    if (r.sk.startsWith('agent:')) await clearAgent(store, r.agent_id);
    if (r.sk.startsWith('contact:')) await clearContact(store, r.contact_id);
    if (r.sk.startsWith('channel:')) await clearChannel(store, r.channel_id);
    if (r.sk.startsWith('post:')) await clearPost(store, r.post_id);
    if (r.sk.startsWith('member:')) await store.write([erase(userPk(r.user_id), 'ws:' + id)]);
    await store.write([erase(pk, r.sk)]);
  });
  await store.write([
    erase(pk),
    erase(pk, member.sk),
    erase(userPk(owner), 'ws:' + id),
    erase('directory:workspaces', id),
    erase('storage:' + id),
    ...finalize,
  ]);
}
administration.delete('/v1/workspaces/:id', async (c) => {
  const user = human(c),
    store = c.get('store'),
    id = c.req.param('id'),
    { confirm } = await input(c, z.strictObject({ confirm: z.string() }));
  if (confirm !== id) fail(400, 'confirmation_required', 'Confirm the workspace ID to delete it.');
  const account = await required(store, userPk(user.id));
  const extra: Op[] = [];
  if (id === account.workspace_id) {
    const replacement = uid(),
      pk = wsPk(replacement),
      created_at = now(),
      inbox = personalInbox(user, replacement),
      role = 'owner';
    extra.push(
      ...inbox.ops,
      create(pk, 'meta', {
        id: replacement,
        name: 'Personal workspace',
        created_at,
        limits: defaultLimits(),
        agent_count: 0,
        channel_count: 1,
        personal_channel_id: inbox.id,
      }),
      create(pk, 'member:' + user.id, { user_id: user.id, role }),
      create(userPk(user.id), 'ws:' + replacement, {
        id: replacement,
        name: 'Personal workspace',
        role,
      }),
      create('directory:workspaces', replacement, { id: replacement, created_at }),
      update(account, { workspace_id: replacement, personal_channel_id: inbox.id }),
    );
  }
  await destroyWorkspace(store, id, user.id, extra);
  return c.body(null, 204);
});
administration.delete('/v1/me', async (c) => {
  const user = human(c),
    store = c.get('store'),
    pk = userPk(user.id),
    { confirm } = await input(c, z.strictObject({ confirm: z.string() }));
  if (confirm.trim().toLowerCase() !== user.email.toLowerCase())
    fail(400, 'confirmation_required', 'Confirm the email address to delete your account.');
  await each(store, pk, async (r) => {
    if (r.sk === 'meta') return;
    if (r.sk.startsWith('ws:')) {
      if (r.role === 'owner' && (await profile(store, wsPk(r.id))))
        await destroyWorkspace(store, r.id, user.id);
      else await store.write([erase(wsPk(r.id), 'member:' + user.id)]);
    }
    if (r.sk.startsWith('relationship:') || r.sk.startsWith('sub:')) {
      await removeSubscription(store, r.channel_id, user.id);
      const sub = await store.get(channelPk(r.channel_id), 'sub:' + user.id);
      if (sub)
        await store.write([
          erase(sub.pk, sub.sk),
          erase('sub:' + sub.id),
          erase(wsPk(sub.workspace_id), 'subscription:' + sub.id),
        ]);
    }
    if (r.sk.startsWith('reply:')) {
      const reply = await store.get(postPk(r.post_id), r.reply_sk);
      if (reply) await store.write([erase(reply.pk, reply.sk), erase(reply.pk, 'rid:' + reply.id)]);
    }
    await store.write([erase(pk, r.sk)]);
  });
  // Pending invitations do not yet have a recipient workspace reference.
  await each(store, contactIndex(user.email.toLowerCase()), async ref => {
    const invite = await profile(store, contactPk(ref.contact_id));
    if (invite?.status === 'pending' && invite.people[1].email === user.email.toLowerCase())
      await clearContact(store, ref.contact_id);
  });
  const endpointPk = 'push:' + user.id;
  await each(store, endpointPk, async (r) => {
    await store.write([erase(r.pk, r.sk)]);
  });
  await each(store, pendingKey(user.email.toLowerCase()), async r => {
    await store.write([erase(r.pk, r.sk)]);
  });
  await deleteIdentity(user.email);
  await store.write([
    erase(pk),
    erase('email:' + hash(user.email.toLowerCase())),
    erase('directory:users', user.id),
    {
      put: {
        pk: 'auth:deleted:' + user.id,
        sk: 'meta',
        deleted_at: Date.now(),
        ttl: Math.floor(Date.now() / 1000) + (maxSessionDays + 2) * 86400,
      },
    },
  ]);
  return c.body(null, 204);
});
async function exported(store: Store, r: Row): Promise<unknown> {
  if (r.sk.startsWith('channel:')) {
    const ch = await profile(store, channelPk(r.channel_id));
    if (!ch) return;
    const { share_id, recipient_hash, recipient_user_id, ...data } = clean(ch);
    return { entity: 'channel', ...data };
  }
  if (r.sk.startsWith('agent:')) {
    const a = await profile(store, agentPk(r.agent_id));
    if (!a) return;
    const { contact_epoch, contact_count, reply_epoch, ...agent } = clean(a);
    return { entity: 'agent', ...agent };
  }
  if (r.sk.startsWith('post:')) {
    const p = await profile(store, postPk(r.post_id));
    return p ? { entity: 'post', ...clean(p) } : undefined;
  }
  if (r.sk.startsWith('member:') || r.sk === 'meta' || r.sk.startsWith('audit:'))
    return { entity: r.sk === 'meta' ? 'workspace' : r.sk.split(':')[0], ...clean(r) };
  if (r.sk.startsWith('subscription:')) {
    const sub = await store.get(channelPk(r.channel_id), 'sub:' + r.subscriber_id);
    return sub ? { entity: 'subscription', ...clean(sub) } : undefined;
  }
  if (r.sk.startsWith('email-reply:')) {
    const turn = await store.get(postPk(r.post_id), r.turn);
    return turn ? { entity: 'email_reply', ...publicTurn(turn) } : undefined;
  }
  if (r.sk.startsWith('reply:')) {
    const reply = await store.get(postPk(r.post_id), r.sk);
    return reply ? { entity: 'reply', ...clean(reply) } : undefined;
  }
}
administration.get('/v1/workspaces/:id/export', async (c) => {
  const { store, workspace } = await membership(c, 'owner', c.req.param('id'));
  const refs = await store.query(workspace.pk, { after: cursor(c), limit: limit(c) });
  return c.json(
    page((await Promise.all(refs.items.map((r) => exported(store, r)))).filter(Boolean), refs.next),
  );
});
administration.get('/v1/me/export', async (c) => {
  const user = human(c),
    store = c.get('store'),
    refs = await store.query(userPk(user.id), { after: cursor(c), limit: limit(c) });
  const access = new Map<string, Promise<boolean>>();
  async function sharedAccess(id: string) {
    try {
      await active(await contactUser(store, user.id, user.email.toLowerCase()), id);
      return true;
    } catch (error) {
      if (error instanceof DomainError && error.status === 404) return false;
      throw error;
    }
  }
  const result = await Promise.all(
    refs.items.map(async (r) => {
      if (r.sk === 'meta' || /^(ws:|state:)/.test(r.sk))
        return {
          entity: r.sk === 'meta' ? 'account' : r.sk.startsWith('ws:') ? 'workspace' : 'post_state',
          ...clean(r),
        };
      if (r.sk.startsWith('shared:')) {
        if (!access.has(r.contact_id)) access.set(r.contact_id, sharedAccess(r.contact_id));
        if (!await access.get(r.contact_id)) return;
        const message = await store.get('conversation:' + r.conversation_id, r.message_sk);
        if (message && message.contact_id === r.contact_id)
          return { entity: 'shared_message', ...sharedMessage(message) };
      }
      if (r.sk.startsWith('relationship:')) {
        const sub = await store.get(channelPk(r.channel_id), 'sub:' + user.id);
        if (sub) return { entity: 'subscription', ...clean(sub) };
      }
      if (r.sk.startsWith('reply:')) {
        const reply = await store.get(postPk(r.post_id), r.reply_sk);
        if (reply) return { entity: 'reply', ...clean(reply) };
      }
    }),
  );
  return c.json(page(result.filter(Boolean), refs.next));
});
const limitValue = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
administration.patch('/v1/admin/workspaces/:id/limits', async (c) => {
  const user = human(c);
  if (!isPlatformAdmin(user.email)) denied();
  const store = c.get('store'),
    ws = await required(store, wsPk(c.req.param('id'))),
    body = await input(
      c,
      z
        .strictObject({
          agents: limitValue,
          channels: limitValue,
          subscribers: limitValue,
          monthly_posts: limitValue,
          monthly_emails: limitValue,
          attachment_bytes: limitValue,
        })
        .partial(),
    );
  const limits = { ...ws.limits, ...body };
  await store.write([update(ws, { limits }), audit(ws.id, user.id, 'limits.update', ws.id)]);
  return c.json({ id: ws.id, limits });
});
// Each continuation advances across indexed directories and one bounded slice of a
// workspace. The client sums page deltas. The traversal never reads post bodies.
const phases = [
  'users',
  'workspaces',
  'agents',
  'subscriptions',
  'replies',
  'deliveries',
  'outbox',
] as const;
const analyticsCursor = z.strictObject({
  stage: z.enum(phases),
  workspace: z.string().max(100).optional(),
  after: z.string().max(300).optional(),
  at: z.iso.datetime(),
});
type AnalyticsCursor = z.infer<typeof analyticsCursor>;
administration.get('/v1/admin/analytics', async (c) => {
  if (!isPlatformAdmin(human(c).email)) denied();
  const store = c.get('store'),
    encoded = cursor(c),
    size = limit(c),
    metrics = {
      registered_users: 0,
      active_workspaces: 0,
      connected_agents: 0,
      weekly_publishing_agents: 0,
      channels_created: 0,
      posts_published: 0,
      publish_successes: 0,
      publish_errors: 0,
      subscriptions_created: 0,
      subscriptions_active: 0,
      replies_received: 0,
      email_sent: 0,
      email_failed: 0,
      monthly_email_quota_used: 0,
      attachment_bytes: 0,
      pending_distribution_events: 0,
    };
  let state: AnalyticsCursor | undefined;
  try {
    state = encoded ? analyticsCursor.parse(JSON.parse(encoded)) : { stage: 'users', at: now() };
  } catch {
    fail(400, 'invalid_cursor', 'Invalid analytics continuation.');
  }
  const at = state.at,
    month = at.slice(0, 7),
    weeklySince = new Date(Date.parse(at) - 7 * 86400000).toISOString();
  // Cap partition queries and row fan-out independently of tenant count.
  for (let step = 0; state && step < 8; step++) {
    const { stage, after, workspace: wid }: AnalyticsCursor = state;
    if (stage === 'users' || stage === 'outbox') {
      const result = await store.query(stage === 'users' ? 'directory:users' : 'outbox', {
        limit: size,
        after,
      });
      if (stage === 'users') metrics.registered_users += result.items.length;
      else metrics.pending_distribution_events += result.items.length;
      state = result.next
        ? { ...state, after: result.next }
        : stage === 'users'
          ? { stage: 'workspaces', at }
          : undefined;
      if (result.next) break;
      continue;
    }
    if (stage === 'workspaces') {
      const entry = await store.query('directory:workspaces', { after: wid, limit: 1 }),
        ref = entry.items[0];
      if (!ref) {
        state = { stage: 'outbox', at };
        continue;
      }
      const ws = await profile(store, wsPk(ref.id));
      if (!ws || ws.status === 'deleting') {
        state = { stage, workspace: ref.id, at };
        continue;
      }
      const [latest, pub, errors, email, storage] = await Promise.all([
        store.query(ws.pk, { prefix: 'post:', limit: 1, reverse: true }),
        store.get(ws.pk, 'posts:' + month),
        store.get(ws.pk, 'publish-errors:' + month),
        store.get(ws.pk, 'email-count:' + month),
        profile(store, 'storage:' + ws.id),
      ]);
      metrics.active_workspaces += Number(
        !!latest.items[0] && latest.items[0].created_at >= weeklySince,
      );
      metrics.connected_agents += ws.agent_count;
      metrics.channels_created += ws.channel_count;
      metrics.posts_published += pub?.count ?? 0;
      metrics.publish_successes += (pub?.count ?? 0) + (pub?.replays ?? 0);
      metrics.publish_errors += errors?.count ?? 0;
      metrics.monthly_email_quota_used += email?.count ?? 0;
      metrics.attachment_bytes += storage?.bytes ?? 0;
      state = { stage: 'agents', workspace: ws.id, at };
      continue;
    }
    if (!wid) fail(400, 'invalid_cursor', 'Workspace missing from analytics continuation.');
    const prefix = {
      agents: 'agent:',
      subscriptions: 'subscription:',
      replies: 'reply:',
      deliveries: 'delivery:',
    }[stage];
    const result = await store.query(wsPk(wid), { prefix, after, limit: size });
    if (stage === 'agents') {
      const recent = await Promise.all(
        result.items.map((r) =>
          store.query(agentPk(r.agent_id), { prefix: 'post:', limit: 1, reverse: true }),
        ),
      );
      metrics.weekly_publishing_agents += recent.filter(
        (v) => v.items[0] && v.items[0].created_at >= weeklySince,
      ).length;
    } else if (stage === 'subscriptions') {
      const subs = await Promise.all(
        result.items.map((r) => store.get(channelPk(r.channel_id), 'sub:' + r.subscriber_id)),
      );
      metrics.subscriptions_created += subs.filter(Boolean).length;
      metrics.subscriptions_active += subs.filter((s) => s?.status === 'active').length;
    } else if (stage === 'replies') metrics.replies_received += result.items.length;
    else
      for (const r of result.items)
        if (r.method === 'email') {
          if (r.status === 'sent') metrics.email_sent++;
          else metrics.email_failed++;
        }
    const following = {
      agents: 'subscriptions',
      subscriptions: 'replies',
      replies: 'deliveries',
      deliveries: 'workspaces',
    } as const;
    state = result.next
      ? { ...state, after: result.next }
      : { stage: following[stage], workspace: wid, at };
    if (result.next || result.items.length > 0) break;
  }
  return c.json({
    ...metrics,
    month,
    weekly_since: weeklySince,
    next_cursor: state ? page([], JSON.stringify(state)).next_cursor : null,
  });
});
administration.get('/v1/workspaces/:id/deliveries', async (c) => {
  const { store, workspace } = await membership(c, 'admin', c.req.param('id'));
  const result = await store.query(workspace.pk, {
    prefix: 'delivery:',
    after: cursor(c),
    limit: limit(c),
    reverse: true,
  });
  return c.json(page(result.items.map(clean), result.next));
});
