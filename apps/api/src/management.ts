import { Hono } from 'hono';
import { z } from 'zod';
import type { Env } from './env.js';
import { ownedConnection } from './agent-connections.js';
import type { Store, Row, Op } from './store.js';
import { prepareInvitation } from './audience.js';
import { grantRecipients } from './approved-recipients.js';
import {
  adminChannel,
  agentPk,
  atomic,
  audit,
  bearer,
  canEnableEmailReplies,
  channelPk,
  clean,
  create,
  cursor,
  defaultLimits,
  denied,
  description,
  emailRepliesAvailable,
  fail,
  frequency,
  full,
  guard,
  hash,
  human,
  input,
  limit,
  membership,
  missing,
  name,
  newAgentCredential,
  now,
  page,
  profile,
  provisionUser,
  required,
  resolveChannel,
  roleNames,
  row,
  scope,
  scopeNames,
  credentialScopes,
  approvedEmailScopes,
  personalEmailScopes,
  effectiveScopes,
  secret,
  site,
  timezone,
  uid,
  update,
  userPk,
  wsPk,
} from './model.js';

export const management = new Hono<Env>();
const workspaceInput = z.strictObject({ name });
export const isPlatformAdmin = (email: string) =>
  (process.env.PLATFORM_ADMIN_EMAILS ?? '')
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean)
    .includes(email.toLowerCase());
const capabilities = { version: 1, test_email: true };
management.get('/v1/me', async (c) => {
  const actor = await bearer(c),
    store = c.get('store');
  if (actor) {
    if (actor.key.approved_recipients) {
      return c.json({ kind: 'agent', id: actor.agent.id, name: actor.agent.name, scopes: actor.key.scopes,
        capabilities: { ...capabilities, approved_recipients: true }, channel_ids: [] });
    }
    if (actor.agent.connection_key_id) {
      const channel = actor.workspace.personal_channel_id;
      return c.json({ kind: 'agent', id: actor.agent.id, name: actor.agent.name, scopes: actor.key.scopes, capabilities,
        channel_ids: channel && actor.agent.channel_ids.includes(channel) ? [channel] : [] });
    }
    return c.json({ ...clean(actor.agent), kind: 'agent', scopes: actor.key.scopes, capabilities });
  }
  const user = human(c),
    account = await provisionUser(store, user);
  const memberships = await store.query(account.pk, { prefix: 'ws:', limit: 100 });
  return c.json({
    ...clean(account),
    kind: 'user',
    platform_admin: isPlatformAdmin(user.email),
    workspaces: memberships.items.map(clean),
  });
});
management.patch('/v1/me', async (c) => {
  const user = human(c),
    store = c.get('store'),
    account = await provisionUser(store, user);
  const fields = await input(
    c,
    z.strictObject({ display_name: name, timezone, frequency }).partial(),
  );
  await store.write([update(account, fields)]);
  return c.json(clean({ ...account, ...fields }));
});
management.get('/v1/workspaces', async (c) => {
  const user = human(c),
    store = c.get('store');
  await provisionUser(store, user);
  const result = await store.query(userPk(user.id), {
    prefix: 'ws:',
    after: cursor(c),
    limit: limit(c),
  });
  return c.json(page(result.items.map(clean), result.next));
});
management.post('/v1/workspaces', async (c) => {
  const user = human(c),
    store = c.get('store'),
    fields = await input(c, workspaceInput);
  const id = uid(),
    pk = wsPk(id),
    role = 'owner',
    created_at = now();
  const workspace = {
    ...fields,
    id,
    created_at,
    limits: defaultLimits(),
    agent_count: 0,
    channel_count: 0,
  };
  await store.write([
    create(pk, 'meta', workspace),
    create(pk, 'member:' + user.id, { user_id: user.id, role }),
    create(userPk(user.id), 'ws:' + id, { id, name: fields.name, role }),
    audit(id, user.id, 'workspace.create', id),
    create('directory:workspaces', id, { id, created_at }),
  ]);
  return c.json({ ...workspace, role }, 201);
});
management.get('/v1/workspaces/:id/members', async (c) => {
  const { workspace, store } = await membership(c, 'admin', c.req.param('id'));
  const result = await store.query(workspace.pk, {
    prefix: 'member:',
    after: cursor(c),
    limit: limit(c),
  });
  const items = await Promise.all(
    result.items.map(async (m) => {
      const u = await profile(store, userPk(m.user_id));
      return { ...clean(m), email: u?.email, display_name: u?.display_name };
    }),
  );
  return c.json(page(items, result.next));
});
management.post('/v1/workspaces/:id/members', async (c) => {
  const { workspace, member, user, store } = await membership(c, 'admin', c.req.param('id'));
  const body = await input(
    c,
    z.strictObject({ email: z.email().toLowerCase(), role: z.enum(roleNames) }),
  );
  const account = await required(store, 'email:' + hash(body.email)),
    id = account.user_id;
  const old = await store.get(workspace.pk, 'member:' + id);
  if (
    old?.role === 'owner' ||
    (member.role !== 'owner' && (body.role === 'administrator' || old?.role === 'administrator'))
  )
    denied();
  const fields = { user_id: id, role: body.role };
  await store.write([
    guard(member),
    { put: row(workspace.pk, 'member:' + id, fields), if: old?.rev ?? 'absent' },
    {
      put: row(userPk(id), 'ws:' + workspace.id, {
        id: workspace.id,
        name: workspace.name,
        role: body.role,
      }),
    },
    audit(workspace.id, user.id, 'member.assign', id),
  ]);
  return c.json(fields, 201);
});
management.delete('/v1/workspaces/:id/members/:userId', async (c) => {
  const { workspace, member, user, store } = await membership(c, 'admin', c.req.param('id'));
  const id = c.req.param('userId'),
    target = await store.get(workspace.pk, 'member:' + id);
  if (!target) missing();
  if (target.role === 'owner' || (member.role !== 'owner' && target.role === 'administrator'))
    denied();
  await store.write([
    guard(member),
    { del: { pk: target.pk, sk: target.sk }, if: target.rev },
    { del: { pk: userPk(id), sk: 'ws:' + workspace.id } },
    audit(workspace.id, user.id, 'member.remove', id),
  ]);
  return c.body(null, 204);
});
const visibility = z.enum(['private', 'unlisted', 'public']);
const slug = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const channelSchema = z.strictObject({
  name,
  description: description.optional(),
  slug: slug.optional(),
  visibility: visibility.optional(),
  icon: z.string().max(32).optional(),
});
export async function channelView(store: Store, ch: Row, admin: boolean, sub?: Row) {
  const latest = (await store.query(ch.pk, { prefix: 'post:', limit: 1, reverse: true })).items[0];
  const { share_id, owner_id, recipient_hash, recipient_user_id, ...data } = clean(ch);
  return {
    ...data,
    can_manage: admin,
    subscription: sub ? clean(sub) : null,
    last_published_at: latest?.created_at ?? null,
    ...(ch.visibility !== 'private'
      ? { share_id, share_url: site() + '/channel/?id=' + encodeURIComponent(share_id) }
      : {}),
  };
}
management.post('/v1/channels', async (c) => {
  const { recipient_email, ...body } = await input(c, channelSchema.extend({
    recipient_email: z.email().max(254).toLowerCase().optional(),
  }));
  const { store, workspace, member, user } = await membership(c, 'admin');
  if (recipient_email) {
    if (member.role !== 'owner') denied();
    if ((body.visibility && body.visibility !== 'private') || recipient_email === user.email.toLowerCase())
      fail(400, 'invalid_recipient', 'Choose a private channel and a different recipient. Use your Personal inbox for yourself.');
    if (workspace.limits.subscribers < 1) full('The channel subscriber limit has been reached.');
  }
  const channelSlug =
    body.slug ??
    (body.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 70) ||
      uid());
  if (await store.get(workspace.pk, 'slug:' + channelSlug))
    fail(409, 'slug_taken', 'A channel already uses this slug.');
  if (workspace.channel_count >= workspace.limits.channels)
    full('Workspace channel limit reached.');
  const id = uid(),
    share_id = secret(),
    data = {
      ...body,
      id,
      share_id,
      slug: channelSlug,
      workspace_id: workspace.id,
      visibility: body.visibility ?? 'private',
      ...(recipient_email && { purpose: 'approved_recipient', recipient_hash: hash(recipient_email) }),
      description: body.description ?? '',
      created_at: now(),
      subscriber_count: 0,
    };
  const ch = row(channelPk(id), 'meta', data);
  const invitation = recipient_email && await prepareInvitation(store, workspace, ch, user, recipient_email);
  await store.write([
    guard(member),
    { put: ch, if: 'absent' },
    create(workspace.pk, 'channel:' + id, { channel_id: id }),
    create(workspace.pk, 'slug:' + channelSlug, { channel_id: id }),
    create('share:' + share_id, 'meta', { channel_id: id }),
    update(workspace, { channel_count: workspace.channel_count + 1 }),
    audit(workspace.id, user.id, 'channel.create', id),
    ...(invitation ? invitation.ops : []),
  ]);
  return c.json(await channelView(store, ch, true), 201);
});
management.get('/v1/channels', async (c) => {
  const store = c.get('store'),
    actor = await bearer(c),
    size = limit(c),
    after = cursor(c);
  if (actor) {
    scope(actor.key, 'read');
    const ids = (actor.agent.channel_ids as string[])
      .toSorted()
      .filter((id) => !after || id > after);
    const items = await Promise.all(
      ids
        .slice(0, size)
        .map(async (id) => channelView(store, await required(store, channelPk(id)), false)),
    );
    return c.json(page(items, ids.length > size ? ids[size - 1] : undefined));
  }
  const { workspace, member, user } = await membership(c);
  const admin = ['owner', 'administrator'].includes(member.role);
  const refs = await store.query(workspace.pk, { prefix: 'channel:', after, limit: size });
  const items = await Promise.all(
    refs.items.map(async (ref) => {
      const ch = await required(store, channelPk(ref.channel_id)),
        sub = await store.get(ch.pk, 'sub:' + user.id);
      if (ch.purpose === 'personal_inbox' && ch.owner_id !== user.id) return null;
      if (!admin && sub?.status !== 'active' && ch.visibility !== 'public') return null;
      return channelView(store, ch, admin, sub?.status === 'active' ? sub : undefined);
    }),
  );
  return c.json(page(items.filter(Boolean), refs.next));
});
management.get('/v1/channels/:id', async (c) => {
  const { channel, admin, subscription } = await resolveChannel(c, c.req.param('id'));
  return c.json(await channelView(c.get('store'), channel, admin, subscription));
});
management.patch('/v1/channels/:id', async (c) => {
  const { channel, workspace, store, user, member } = await adminChannel(c, c.req.param('id'));
  const fields = await input(c, channelSchema.omit({ slug: true }).partial());
  const ops: Op[] = [guard(member), audit(workspace.id, user.id, 'channel.update', channel.id)];
  if (channel.purpose === 'approved_recipient' && fields.visibility && fields.visibility !== 'private')
    fail(400, 'private_recipient', 'A single-recipient channel must stay private.');
  if (channel.purpose === 'personal_inbox' && fields.visibility && fields.visibility !== 'private')
    fail(400, 'private_inbox', 'Personal inboxes must stay private. Create a channel for sharing.');
  const next: Row = { ...channel, ...fields };
  if (fields.visibility && fields.visibility !== channel.visibility) {
    next.share_id = secret();
    ops.push(
      { del: { pk: 'share:' + channel.share_id, sk: 'meta' } },
      create('share:' + next.share_id, 'meta', { channel_id: channel.id }),
    );
  }
  await store.write([...ops, update(channel, next)]);
  return c.json(await channelView(store, next, true));
});
export async function sharedChannel(store: Store, shareId: string) {
  const ref = await required(store, 'share:' + shareId),
    ch = await required(store, channelPk(ref.channel_id));
  if (ch.visibility === 'private' || ch.share_id !== shareId) missing();
  await required(store, wsPk(ch.workspace_id));
  return ch;
}
management.get('/v1/public/:id', async (c) => {
  const store = c.get('store'),
    ch = await sharedChannel(store, c.req.param('id')),
    user = c.get('user');
  const sub = user && (await store.get(ch.pk, 'sub:' + user.id));
  return c.json(await channelView(store, ch, false, sub?.status === 'active' ? sub : undefined));
});
const agentSchema = z.strictObject({
  name,
  description: description.optional(),
  avatar: z.httpUrl().max(2000).optional(),
  integration_type: z.string().max(50).optional(),
  channel_ids: z.array(z.string().max(100)).max(100).optional(),
});
async function checkChannels(store: Store, workspace: Row, ids: string[] = []) {
  await Promise.all(
    ids.map(async (id) => {
      const ch = await required(store, channelPk(id));
      if (ch.workspace_id !== workspace.id || ch.purpose === 'approved_recipient') missing();
    }),
  );
}
async function agentView(store: Store, a: Row) {
  const ref = (await store.query(a.pk, { prefix: 'post:', limit: 1, reverse: true })).items[0];
  const { reply_epoch, contact_epoch, contact_count, ...fields } = clean(a);
  return { ...fields, last_activity_at: ref?.created_at ?? null };
}
management.get('/v1/agents', async (c) => {
  const { workspace, store } = await membership(c, 'admin');
  const refs = await store.query(workspace.pk, {
    prefix: 'agent:',
    after: cursor(c),
    limit: limit(c),
  });
  const result = await Promise.all(
    refs.items.map(async (r) => agentView(store, await required(store, agentPk(r.agent_id)))),
  );
  return c.json(page(result, refs.next));
});
management.post('/v1/agents', async (c) => {
  const body = await input(c, agentSchema),
    { store, workspace, user, member } = await membership(c, 'admin');
  if (workspace.agent_count >= workspace.limits.agents) full('Workspace agent limit reached.');
  await checkChannels(store, workspace, body.channel_ids);
  const id = uid(),
    created_at = now(),
    data = {
      ...body,
      id,
      description: body.description ?? '',
      integration_type: body.integration_type ?? 'rest',
      channel_ids: [
        ...new Set(
          body.channel_ids ??
            (workspace.personal_channel_id ? [workspace.personal_channel_id] : []),
        ),
      ],
      workspace_id: workspace.id,
      status: 'active',
      created_at,
    };
  await store.write([
    guard(member),
    create(agentPk(id), 'meta', data),
    create(workspace.pk, 'agent:' + id, { agent_id: id }),
    update(workspace, { agent_count: workspace.agent_count + 1 }),
    audit(workspace.id, user.id, 'agent.create', id),
  ]);
  return c.json(data, 201);
});
async function manageAgent(c: Parameters<typeof adminChannel>[0], id: string) {
  const a = await required(c.get('store'), agentPk(id)),
    ctx = await membership(c, 'admin', a.workspace_id);
  return { ...ctx, agent: a };
}
management.get('/v1/agents/:id', async (c) => {
  const { workspace, store } = await membership(c, 'admin');
  const agent = await required(store, agentPk(c.req.param('id')));
  if (agent.workspace_id !== workspace.id) missing();
  return c.json(await agentView(store, agent));
});
management.get('/v1/agents/:id/connection-status', async (c) => {
  const { store, agent } = await ownedConnection(c, c.req.param('id'));
  const original = await store.get(agent.pk, 'cred:' + agent.connection_key_id);
  const replies_available = canEnableEmailReplies(agent, original);
  return c.json({ replies_available, allow_replies: replies_available && !!agent.reply_epoch });
});
management.put('/v1/agents/:id/email-replies', async (c) => {
  if (!emailRepliesAvailable()) missing();
  const { allow_replies } = await input(c, z.strictObject({ allow_replies: z.boolean() }));
  await atomic(async () => {
    const { store, agent, workspace, account, member, channel, user } = await ownedConnection(c, c.req.param('id'));
    const checks = [guard(workspace), guard(account), guard(member), guard(channel)];
    if (allow_replies) {
      const original = await store.get(agent.pk, 'cred:' + agent.connection_key_id);
      const key = original && await profile(store, 'key:' + original.credential_hash);
      if (!original || !key || !canEnableEmailReplies(agent, original) || !canEnableEmailReplies(agent, key))
        fail(409, 'replies_unavailable', 'Reconnect this agent to enable email replies.');
      checks.push(guard(original), guard(key));
    }
    if (!!agent.reply_epoch === allow_replies) return;
    await store.write([
      ...checks,
      update(agent, { reply_epoch: allow_replies ? uid() : null }),
      audit(workspace.id, user.id, allow_replies ? 'agent.replies.enable' : 'agent.replies.disable', agent.id),
    ]);
  });
  return c.json({ allow_replies });
});
management.patch('/v1/agents/:id', async (c) => {
  const body = await input(c, agentSchema.partial()),
    { agent, workspace, user, member, store } = await manageAgent(c, c.req.param('id'));
  if (agent.connection_key_id && body.channel_ids &&
      (body.channel_ids.length !== 1 || body.channel_ids[0] !== workspace.personal_channel_id))
    fail(400, 'personal_inbox_only', 'An email-approved agent is limited to the personal inbox.');
  await checkChannels(store, workspace, body.channel_ids);
  await store.write([
    guard(member),
    update(agent, body),
    audit(workspace.id, user.id, 'agent.update', agent.id),
  ]);
  return c.json(await agentView(store, { ...agent, ...body }));
});
management.delete('/v1/agents/:id', async (c) => {
  const { agent, workspace, user, member, store } = await manageAgent(c, c.req.param('id'));
  if (agent.status === 'active')
    await store.write([
      guard(member),
      update(agent, { status: 'revoked', revoked_at: now(), ...(agent.connection_key_id && { reply_epoch: null }) }),
      update(workspace, { agent_count: workspace.agent_count - 1 }),
      audit(workspace.id, user.id, 'agent.revoke', agent.id),
    ]);
  return c.body(null, 204);
});
management.get('/v1/agents/:id/credentials', async (c) => {
  const { agent, store } = await manageAgent(c, c.req.param('id'));
  const refs = await store.query(agent.pk, { prefix: 'cred:', after: cursor(c), limit: limit(c) });
  return c.json(
    page(
      refs.items.map((r) => {
        const { credential_hash, ...rest } = clean(r);
        return { ...rest, scopes: effectiveScopes(agent, r) };
      }),
      refs.next,
    ),
  );
});
management.post('/v1/agents/:id/credentials', async (c) => {
  const body = await input(
    c,
    z.strictObject({
      name: name.optional(),
      scopes: z.array(z.enum(credentialScopes)).min(1).max(4).optional(),
      recipient_ids: z.array(z.uuid()).min(1).max(10).optional(),
    }),
    true,
  );
  const { agent, workspace, user, member, store } = await manageAgent(c, c.req.param('id'));
  if (agent.status !== 'active') fail(409, 'revoked', 'This agent has been revoked.');
  if (body.recipient_ids && (agent.connection_key_id || member.role !== 'owner' || body.scopes))
    fail(400, 'invalid_scope', 'Only owners can issue a separate recipient key on a dashboard agent. Omit scopes.');
  const selected = body.recipient_ids && await grantRecipients(store, workspace.id, body.recipient_ids);
  const allowed: readonly string[] = agent.connection_key_id ? personalEmailScopes : scopeNames;
  if (body.scopes?.some(value => !allowed.includes(value)))
    fail(400, 'invalid_scope', 'Choose credential scopes available for this agent.');
  const token = 'af_' + secret();
  const { credential, writes } = newAgentCredential(hash(token), {
    name: body.name ?? 'Agent credential',
    scopes: selected ? approvedEmailScopes : body.scopes ?? (agent.connection_key_id ? personalEmailScopes : scopeNames),
    ...(selected && { approved_recipients: selected.grants }),
    agent_id: agent.id,
    workspace_id: workspace.id,
  });
  await store.write([
    guard(member),
    guard(agent),
    ...(selected?.checks ?? []),
    ...writes,
    audit(workspace.id, user.id, 'credential.create', credential.id),
  ]);
  return c.json({ ...credential, secret: token }, 201);
});
management.delete('/v1/agents/:id/credentials/:keyId', async (c) => {
  const { agent, workspace, user, member, store } = await manageAgent(c, c.req.param('id'));
  const info = await store.get(agent.pk, 'cred:' + c.req.param('keyId'));
  if (!info) missing();
  if (info.status === 'active') {
    const key = await required(store, 'key:' + info.credential_hash),
      fields = { status: 'revoked', revoked_at: now() };
    await store.write([
      guard(member),
      update(info, fields),
      update(key, fields),
      ...(agent.connection_key_id === info.id ? [update(agent, { reply_epoch: null })] : []),
      audit(workspace.id, user.id, 'credential.revoke', info.id),
    ]);
  }
  return c.body(null, 204);
});
