import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Context } from 'hono';
import { z } from 'zod';
import type { Env } from './env.js';
import { directMcpResource } from './mcp-endpoints.js';
import { Conflict, type Store, type Row, type Op } from './store.js';

export type Ctx = Context<Env>;
export type Human = { id: string; email: string };
export const uid = () => randomUUID();
export const now = () => new Date().toISOString();
export const secret = () => randomBytes(32).toString('base64url');
export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const userPk = (id: string) => 'user:' + id;
export const wsPk = (id: string) => 'workspace:' + id;
export const channelPk = (id: string) => 'channel:' + id;
export const agentPk = (id: string) => 'agent:' + id;
export const postPk = (id: string) => 'post:' + id;
export const profile = (store: Store, pk: string) => store.get(pk, 'meta');
export const row = (pk: string, sk: string, fields: Record<string, unknown> = {}): Row => ({
  ...fields,
  pk,
  sk,
});
export const create = (pk: string, sk: string, fields?: Record<string, unknown>): Op => ({
  put: row(pk, sk, fields),
  if: 'absent',
});
export const update = (r: Row, fields: Record<string, unknown>): Op => ({
  put: { ...r, ...fields },
  if: r.rev,
});
export const guard = (r: Row): Op => ({ check: { pk: r.pk, sk: r.sk }, if: r.rev });
export const remove = (r: Row): Op => ({ del: { pk: r.pk, sk: r.sk }, if: r.rev });
export function clean(r: Row) {
  const { pk, sk, rev, ttl, ...data } = r;
  return data;
}
export const envInt = (key: string, fallback: number) => {
  const v = Number(process.env[key] ?? fallback);
  return Number.isSafeInteger(v) && v >= 0 ? v : fallback;
};
export const defaultLimits = () => ({
  agents: envInt('AGENT_LIMIT', 5),
  channels: envInt('CHANNEL_LIMIT', 10),
  monthly_posts: envInt('MONTHLY_POST_LIMIT', 1000),
  subscribers: envInt('SUBSCRIBER_LIMIT', 100),
  monthly_emails: envInt('MONTHLY_EMAIL_LIMIT', 3000),
  attachment_bytes: envInt('ATTACHMENT_BYTE_LIMIT', 1073741824),
});
export class DomainError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export function fail(status: number, code: string, message: string): never {
  throw new DomainError(status, code, message);
}
export function missing(): never {
  return fail(404, 'not_found', 'Resource not found.');
}
export function denied(): never {
  return fail(403, 'forbidden', 'Your account does not have permission for this action.');
}
export function unauthorized(): never {
  return fail(401, 'unauthorized', 'Sign in or supply an active agent credential.');
}
export function full(message: string): never {
  return fail(429, 'quota_exceeded', message);
}
export async function atomic<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof Conflict) || i >= 24) throw e;
      await delay(Math.random() * Math.min(100, 2 ** i));
    }
  }
}
export function errorResponse(error: Error, c: Ctx) {
  if (error instanceof DomainError)
    return c.json(
      { error: { code: error.code, message: error.message }, request_id: c.get('requestId') },
      error.status as 400,
    );
  if (error instanceof z.ZodError)
    return c.json(
      {
        error: {
          code: 'invalid_input',
          message: error.issues
            .map((i) => i.path.join('.') + ' ' + i.message)
            .join(', ')
            .slice(0, 800),
        },
        request_id: c.get('requestId'),
      },
      400,
    );
  if (error instanceof Conflict)
    return c.json(
      {
        error: { code: 'conflict', message: 'Concurrent change. Retry this request.' },
        request_id: c.get('requestId'),
      },
      409,
    );
  throw error;
}
export async function input<T extends z.ZodType>(
  c: Ctx,
  schema: T,
  optional = false,
): Promise<z.output<T>> {
  let body: unknown;
  try {
    const text = await c.req.text();
    body = optional && !text ? {} : JSON.parse(text);
  } catch {
    fail(400, 'invalid_json', 'Expected a JSON object.');
  }
  return schema.parse(body);
}
export const name = z.string().trim().min(1).max(100);
export const description = z.string().trim().max(2000);
export const timezone = z
  .string()
  .max(80)
  .refine((v) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: v });
      return true;
    } catch {
      return false;
    }
  }, 'Unknown time zone');
export const frequency = z.enum(['none', 'instant', 'daily', 'weekly']);
export const scopeNames = ['read', 'publish', 'replies', 'update'] as const;
export const personalEmailScopes = ['email:send:personal', 'delivery:read:own'] as const;
export const approvedEmailScopes = ['email:send:approved', 'delivery:read:own'] as const;
export const credentialScopes = [...scopeNames, ...personalEmailScopes, 'email:send:approved'] as const;
export type RecipientGrant = { id: string; consent_id: string };

// Only the owner can grant this permission to the key issued at approval.
// It is never a default, a legacy scope alias or a choice on a new key.
export const contactScope = 'contacts:communicate';
export const personalReplyScope = 'email:replies:own';
export const emailRepliesAvailable = () =>
  process.env.EMAIL_REPLIES === 'true' || (!process.env.TABLE_NAME && process.env.EMAIL_REPLIES !== 'false');

export function canEnableEmailReplies(agent: Row, key?: Row): boolean {
  return emailRepliesAvailable() && originalConnection(agent, key);
}
export function originalConnection(agent: Row, key?: Row) {
  return !!agent.connection_key_id && !!key && !key.approved_recipients &&
    agent.connection_key_id === key.id && agent.id === key.agent_id && agent.workspace_id === key.workspace_id &&
    key.scopes.includes('email:send:personal') && personalKeyStatus(agent, key) === 'active';
}

export function effectiveScopes(agent: Row, key: Row): string[] {
  const stored: string[] = key.scopes;
  if (!agent.connection_key_id) return stored.filter(scope => scope !== personalReplyScope && scope !== contactScope);
  // Honor narrower keys previously issued on the same mailbox-approved agent.
  const scopes: string[] = personalEmailScopes.filter((scope) => stored.includes(scope) ||
    stored.includes(scope === 'email:send:personal' ? 'publish' : 'read'));
  if (agent.reply_epoch && canEnableEmailReplies(agent, key)) scopes.push(personalReplyScope);
  if (agent.contact_epoch && originalConnection(agent, key)) scopes.push(contactScope);
  return scopes;
}

export function personalKeyStatus(agent: Row, key?: Row): 'active' | 'revoked' | 'expired' {
  if (agent.status !== 'active' || !key || key.status === 'revoked') return 'revoked';
  if (key.status === 'expired') return 'expired';
  if (key.status !== 'active') return 'revoked';
  if (key.expires_at != null) {
    const expiry = typeof key.expires_at === 'number' ? key.expires_at : Date.parse(key.expires_at);
    if (!Number.isFinite(expiry) || expiry <= Date.now()) return 'expired';
  }
  return 'active';
}

export function inactivePersonalKey(status: 'revoked' | 'expired', httpStatus = 401): never {
  return fail(httpStatus, 'credential_' + status, 'This personal email credential has ' +
    (status === 'expired' ? 'expired' : 'been revoked') +
    '. Start a new connection on the sender and ask the owner to approve it by email.');
}

// Authentication looks up the hashed secret. Agent owners list and revoke it by ID.
// The caller commits both records together with its authorization checks.
export function newAgentCredential(credentialHash: string, fields: {
  agent_id: string;
  workspace_id: string;
  name: string;
  scopes: readonly (typeof credentialScopes)[number][];
  approved_recipients?: RecipientGrant[];
  created_at?: string;
}) {
  const credential = {
    id: uid(),
    name: fields.name,
    scopes: [...new Set(fields.scopes)],
    ...(fields.approved_recipients && { approved_recipients: fields.approved_recipients }),
    status: 'active',
    created_at: fields.created_at ?? now(),
    agent_id: fields.agent_id,
    workspace_id: fields.workspace_id,
  };
  const writes = [
    create('key:' + credentialHash, 'meta', credential),
    create(agentPk(credential.agent_id), 'cred:' + credential.id, {
      ...credential, credential_hash: credentialHash,
    }),
  ];
  return { credential, writes };
}
export const roleNames = ['administrator', 'member', 'viewer'] as const;
export function human(c: Ctx): Human {
  if (c.req.header('Authorization')) denied();
  return c.get('user') ?? unauthorized();
}
export async function required(store: Store, pk: string) {
  const found = await profile(store, pk);
  if (!found || found.status === 'deleting') missing();
  return found;
}
export function personalInbox(user: Human, wid: string, slug = 'inbox') {
  const id = uid(),
    subId = uid(),
    created_at = now(),
    share_id = secret(),
    channelName = 'Personal inbox';
  const pk = channelPk(id),
    wk = wsPk(wid),
    up = userPk(user.id);
  const subscription = {
    id: subId,
    channel_id: id,
    channel_name: channelName,
    workspace_id: wid,
    subscriber_id: user.id,
    email: user.email.toLowerCase(),
    status: 'active',
    push: false,
    frequency: 'instant',
    timezone: 'UTC',
    created_at,
  };
  const ops: Op[] = [
    create(pk, 'meta', {
      id,
      workspace_id: wid,
      name: channelName,
      description: 'Private updates from your agents.',
      purpose: 'personal_inbox',
      owner_id: user.id,
      slug,
      share_id,
      visibility: 'private',
      created_at,
      subscriber_count: 1,
    }),
    create(wk, 'slug:' + slug, { channel_id: id }),
    create(wk, 'channel:' + id, { channel_id: id }),
    create('share:' + share_id, 'meta', { channel_id: id }),
    create(pk, 'sub:' + user.id, subscription),
    create('sub:' + subId, 'meta', { channel_id: id, subscriber_id: user.id }),
    create(wk, 'subscription:' + subId, { channel_id: id, subscriber_id: user.id }),
    create(up, 'relationship:' + id, { workspace_id: wid, channel_id: id }),
    create(up, 'sub:' + id, { workspace_id: wid, channel_id: id }),
  ];
  return { id, ops };
}
export async function provisionUser(store: Store, user: Human) {
  const pk = userPk(user.id);
  return atomic(async () => {
    const existing = await profile(store, pk);
    if (existing?.personal_channel_id) return existing;
    const wid = existing?.workspace_id ?? 'personal-' + hash(user.id).slice(0, 32),
      wk = wsPk(wid);
    const slug =
      existing && (await store.get(wk, 'slug:inbox'))
        ? 'personal-inbox-' + uid().slice(0, 8)
        : 'inbox';
    const inbox = personalInbox(user, wid, slug);
    if (existing) {
      const workspace = await required(store, wk);
      await store.write([
        ...inbox.ops,
        update(existing, { personal_channel_id: inbox.id }),
        update(workspace, {
          channel_count: workspace.channel_count + 1,
          personal_channel_id: inbox.id,
        }),
      ]);
      return { ...existing, personal_channel_id: inbox.id };
    }
    const created_at = now(),
      role = 'owner',
      workspace = {
        id: wid,
        name: 'Personal workspace',
        created_at,
        limits: defaultLimits(),
        channel_count: 1,
        agent_count: 0,
        personal_channel_id: inbox.id,
      };
    const data = {
      ...user,
      email: user.email.toLowerCase(),
      display_name: user.email.split('@')[0],
      timezone: 'UTC',
      frequency: 'daily',
      workspace_id: wid,
      personal_channel_id: inbox.id,
      created_at,
    };
    const emailKey = 'email:' + hash(data.email);
    const binding = await profile(store, emailKey);
    if (binding && binding.user_id !== user.id)
      fail(409, 'identity_changed', 'This email belongs to another account.');
    await store.write([
      ...inbox.ops,
      create(pk, 'meta', data),
      create(wk, 'meta', workspace),
      create(wk, 'member:' + user.id, { user_id: user.id, role }),
      create(pk, 'ws:' + wid, { id: wid, name: workspace.name, role }),
      create('directory:users', user.id, { id: user.id, created_at }),
      create('directory:workspaces', wid, { id: wid, created_at }),
      binding ? guard(binding) : create(emailKey, 'meta', { user_id: user.id }),
    ]);
    return row(pk, 'meta', data);
  });
}
export async function membership(
  c: Ctx,
  role: 'any' | 'admin' | 'owner' = 'any',
  explicit?: string,
) {
  const user = human(c),
    store = c.get('store'),
    account = await provisionUser(store, user);
  const id = explicit ?? c.req.header('X-Workspace-Id') ?? account.workspace_id;
  const wk = wsPk(id),
    member = await store.get(wk, 'member:' + user.id);
  if (!member) missing();
  if (
    (role === 'admin' && !['owner', 'administrator'].includes(member.role)) ||
    (role === 'owner' && member.role !== 'owner')
  )
    denied();
  return { user, workspace: await required(store, wk), member, store };
}
export function audit(
  workspace_id: string,
  user_id: string,
  action: string,
  resource_id: string,
): Op {
  const created_at = now();
  return create(wsPk(workspace_id), 'audit:' + created_at + ':' + uid(), {
    user_id,
    action,
    resource_id,
    created_at,
  });
}
export async function authenticateAgent(store: Store, token: string, expectedResource?: string) {
  let credentialHash = hash(token);
  let grant: Row | undefined;
  if (token.startsWith('af_oat_')) {
    grant = await store.get('OAUTH#TOKEN#' + credentialHash, 'META');
    if (!grant || grant.expires_at <= Date.now()) unauthorized();
    if (expectedResource && (grant.resource ?? directMcpResource()) !== expectedResource) unauthorized();
    credentialHash = grant.credential_hash;
  } else if (!/^af_[A-Za-z0-9_-]{43}$/.test(token)) unauthorized();
  const key = await profile(store, 'key:' + credentialHash);
  if (!key) unauthorized();
  const agent = await profile(store, agentPk(key.agent_id));
  if (!agent || key.workspace_id !== agent.workspace_id) unauthorized();
  if (agent.connection_key_id) {
    const state = personalKeyStatus(agent, key);
    if (state !== 'active') inactivePersonalKey(state);
  } else if (key.status !== 'active' || agent.status !== 'active') unauthorized();
  const workspace = await required(store, wsPk(agent.workspace_id));
  const scopes = effectiveScopes(agent, key);
  // OAuth consent predating this opt-in cannot gain access to private mail.
  const granted = !grant ? scopes : scopes.filter(scope =>
    (scope !== personalReplyScope || grant.reply_epoch === agent.reply_epoch) &&
    (scope !== contactScope || grant.contact_epoch === agent.contact_epoch));
  // Checklist edits verify the original stored credential. A legacy publish
  // alias can send plain reports but cannot authorize an interactive delivery.
  const checklists = originalConnection(agent, key) && granted.includes('delivery:read:own');
  return { agent, workspace, checklists, key: { ...key, scopes: granted } as Row };
}
export async function bearer(c: Ctx) {
  const cached = c.get('agentActor');
  if (cached) return cached;
  const header = c.req.header('Authorization');
  if (!header) return undefined;
  if (!header.startsWith('Bearer ')) unauthorized();
  const actor = await authenticateAgent(c.get('store'), header.slice(7));
  if (actor.key.approved_recipients) {
    const { method, path } = c.req;
    if (actor.agent.connection_key_id) denied();
    if ((method === 'POST' && path === '/v1/email/send') ||
        (method === 'GET' && path === '/v1/email/recipients')) scope(actor.key, 'email:send:approved');
    else if (method === 'GET' && /^\/v1\/posts\/[^/]+\/delivery-status$/.test(path))
      scope(actor.key, 'delivery:read:own');
    else if (!(method === 'GET' && path === '/v1/me') &&
             !(method === 'DELETE' && path === '/v1/email/recipients/current')) denied();
  } else if (actor.agent.connection_key_id) {
    const { method, path } = c.req;
    if (method === 'POST' && path === '/v1/email-conversations') {
      // This credential may propose a draft to its owner, never send an
      // opening email to an arbitrary address by itself.
      if (!originalConnection(actor.agent, actor.key)) denied();
    } else if (method === 'POST' && path === '/v1/email/send') scope(actor.key, 'email:send:personal');
    else if (method === 'POST' && path === '/v1/email/checklist/status') scope(actor.key, 'delivery:read:own');
    else if (method === 'GET' && /^\/v1\/posts\/[^/]+\/delivery-status$/.test(path))
      scope(actor.key, 'delivery:read:own');
    else if ((method === 'GET' && (path === '/v1/email/inbox' || /^\/v1\/email\/threads\/[^/]+$/.test(path))) ||
             (method === 'POST' && /^\/v1\/email\/threads\/[^/]+\/(?:reply|replies\/[^/]+\/acknowledge)$/.test(path)))
      scope(actor.key, personalReplyScope);
    else if ((method === 'GET' && (['/v1/contacts', '/v1/messages'].includes(path) ||
               /^\/v1\/conversations\/[^/]+$/.test(path))) ||
             (method === 'POST' && (path === '/v1/conversations' ||
               /^\/v1\/conversations\/[^/]+\/(messages|drafts)$/.test(path) ||
               /^\/v1\/messages\/[^/]+\/acknowledge$/.test(path)))) scope(actor.key, contactScope);
    else if (!(method === 'GET' && path === '/v1/me') &&
             !(method === 'DELETE' && path === '/v1/agent-connections/current')) denied();
  }
  c.set('agentActor', actor);
  return actor;
}
export function scope(key: Row, name: string) {
  if (!key.scopes.includes(name)) denied();
}
export async function resolveChannel(c: Ctx, ref: string, access: 'read' | 'publish' | 'email' | 'receipt' = 'read') {
  const store = c.get('store'),
    actor = await bearer(c),
    user = actor ? undefined : c.get('user');
  let channel = await profile(store, channelPk(ref));
  if (!channel && actor) {
    const alias = await store.get(wsPk(actor.agent.workspace_id), 'slug:' + ref);
    if (alias) channel = await profile(store, channelPk(alias.channel_id));
  }
  if (!channel) missing();
  await required(store, wsPk(channel.workspace_id));
  if (actor) {
    if (actor.key.approved_recipients) {
      if ((access !== 'email' && access !== 'receipt') || channel.id !== ref ||
          channel.purpose !== 'approved_recipient' || channel.visibility !== 'private' ||
          actor.agent.workspace_id !== channel.workspace_id ||
          !actor.key.approved_recipients.some((grant: RecipientGrant) => grant.id === channel.id)) missing();
      scope(actor.key, access === 'email' ? 'email:send:approved' : 'delivery:read:own');
      return { channel, agent: actor.agent, key: actor.key, user: undefined, admin: false, subscription: undefined };
    }
    if (channel.purpose === 'approved_recipient') missing();
    if (
      actor.agent.workspace_id !== channel.workspace_id ||
      !actor.agent.channel_ids.includes(channel.id)
    )
      missing();
    if (actor.agent.connection_key_id) {
      if (actor.workspace.personal_channel_id !== channel.id || channel.purpose !== 'personal_inbox' ||
          channel.visibility !== 'private' || !channel.owner_id) missing();
      if (access !== 'email' && access !== 'receipt') denied();
      scope(actor.key, access === 'email' ? 'email:send:personal' : 'delivery:read:own');
    } else {
      scope(actor.key, access === 'email' ? 'publish' : access === 'receipt' ? 'read' : access);
    }
    return {
      channel,
      agent: actor.agent,
      key: actor.key,
      user: undefined,
      admin: false,
      subscription: undefined,
    };
  }
  if (access === 'publish' || access === 'email') unauthorized();
  if (channel.purpose === 'personal_inbox' && user?.id !== channel.owner_id) missing();
  const m = user && (await store.get(wsPk(channel.workspace_id), 'member:' + user.id));
  const sub = user && (await store.get(channel.pk, 'sub:' + user.id));
  const admin = !!m && ['owner', 'administrator'].includes(m.role);
  const active = sub?.status === 'active' ? sub : undefined;
  const shareId = c.req.header('X-Channel-Share') ?? c.req.query('share_id');
  const shared = channel.visibility === 'unlisted' && !!shareId && shareId === channel.share_id;
  if (!admin && !active && !shared && channel.visibility !== 'public') missing();
  return { channel, user, agent: undefined, key: undefined, admin, subscription: active };
}
export async function adminChannel(c: Ctx, id: string) {
  const store = c.get('store'),
    ch = await required(store, channelPk(id));
  const ctx = await membership(c, 'admin', ch.workspace_id);
  if (ch.purpose === 'personal_inbox' && ctx.user.id !== ch.owner_id) missing();
  return { ...ctx, channel: ch };
}
export function limit(c: Ctx, max = 100) {
  return z.coerce
    .number()
    .int()
    .min(1)
    .max(max)
    .parse(c.req.query('limit') ?? 30);
}
export function cursor(c: Ctx) {
  const raw = c.req.query('cursor');
  if (!raw) return undefined;
  if (raw.length > 2048 || !/^[a-zA-Z0-9_-]+$/.test(raw))
    fail(400, 'invalid_cursor', 'Invalid page cursor.');
  return Buffer.from(raw, 'base64url').toString();
}
export const page = (items: unknown[], next?: string) => ({
  items,
  next_cursor: next ? Buffer.from(next).toString('base64url') : null,
});
export const site = () =>
  (process.env.PUBLIC_ORIGIN ?? process.env.APP_ORIGIN ?? 'http://localhost:3000').replace(
    /\/$/,
    '',
  );
