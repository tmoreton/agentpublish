import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { emailField, hasSignupInvitation, rateLimit, sourceIp } from './auth.js';
import { identityForApprovedEmail, usingCognito } from './auth-provider.js';
import { connectionMilestone, personalDestination, readDeliveryStatus, suppressKey } from './delivery-receipts.js';
import { connectionEmailName } from './email-frame.js';
import type { Env } from './env.js';
import {
  agentPk, atomic, audit, bearer, channelPk, create, denied, fail, full, guard, hash, input,
  effectiveScopes, inactivePersonalKey, membership, missing, newAgentCredential, now, personalEmailScopes as scopes, personalKeyStatus, profile, provisionUser, required, secret, uid, unauthorized, update, userPk, wsPk, type Ctx,
} from './model.js';
import type { Row, Store } from './store.js';

const tokenField = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const connectionRequestInput = z.strictObject({
  email: emailField,
  agent_name: z.string().trim().min(1).max(100).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u),
});
export const connectionPollInput = z.strictObject({ poll_token: tokenField });
export const connectionReviewInput = z.strictObject({ verification_token: tokenField });
export const connectionCodeInput = z.strictObject({ poll_token: tokenField, code: z.string().regex(/^[0-9]{8}$/) });
const lifetime = 15 * 60;
const codeAttemptLimit = 5;
const codeDigest = (poll: string, code: string) =>
  createHmac('sha256', poll).update('AgentPublish connection approval\0' + code).digest();
const pollKey = (token: string) => 'agent-connection:' + hash(token);
const verifyKey = (token: string) => 'connection-approval:' + hash(token);
export const pendingKey = (email: string) => 'pending-connections:' + hash(email);
// Only a live request with its private seed AND the caller's polling secret can recover the key.
const issuedKey = (poll: string, seed: string) =>
  'af_' + createHmac('sha256', seed).update('AgentPublish connection key\0' + poll).digest('base64url');
function gone(): never { return fail(410, 'connection_expired', 'Start a new agent connection.'); }
async function fresh(store: Store, pk: string) {
  const request = await profile(store, pk);
  if (!request || request.ttl * 1000 <= Date.now()) gone();
  return request;
}
async function forReview(store: Store, token: string) {
  const ref = await fresh(store, verifyKey(token));
  return fresh(store, ref.request_pk);
}
async function onboardingAllowed(store: Store, email: string, binding?: Row) {
  const open = (process.env.PUBLIC_AGENT_ONBOARDING ?? (usingCognito() ? 'false' : 'true')) === 'true';
  return open || Boolean(binding) || await hasSignupInvitation(store, email);
}

export const agentConnections = new Hono<Env>();

async function personalOwner(c: Ctx) {
  const ctx = await membership(c, 'owner');
  const { store, user, workspace } = ctx;
  const account = await required(store, userPk(user.id));
  if (workspace.id !== account.workspace_id || workspace.personal_channel_id !== account.personal_channel_id) missing();
  const channel = await required(store, channelPk(account.personal_channel_id));
  if (channel.owner_id !== user.id || channel.workspace_id !== workspace.id ||
      channel.purpose !== 'personal_inbox' || channel.visibility !== 'private') missing();
  return { ...ctx, account, channel };
}

export async function ownedConnection(c: Ctx, id: string) {
  const ctx = await personalOwner(c);
  const agent = await required(ctx.store, agentPk(id));
  if (!agent.connection_key_id || agent.workspace_id !== ctx.workspace.id ||
      agent.channel_ids?.length !== 1 || agent.channel_ids[0] !== ctx.channel.id) missing();
  return { ...ctx, agent };
}

async function sendingAccess(store: Store, agent: Row) {
  const original = await store.get(agent.pk, 'cred:' + agent.connection_key_id);
  const issued_credential_status = personalKeyStatus(agent, original);
  const canSend = (key: Row) => effectiveScopes(agent, key.scopes).includes('email:send:personal');
  if (agent.status !== 'active' || (issued_credential_status === 'active' && original && canSend(original)))
    return { issued_credential_status, credential_status: issued_credential_status };
  let expired = false, after: string | undefined;
  do {
    const keys = await store.query(agent.pk, { prefix: 'cred:', after });
    for (const key of keys.items) {
      if (!canSend(key)) continue;
      const state = personalKeyStatus(agent, key);
      if (state === 'active') return { issued_credential_status, credential_status: state };
      if (state === 'expired') expired = true;
    }
    after = keys.next;
  } while (after);
  return { issued_credential_status, credential_status: expired ? 'expired' : 'revoked' };
}

export async function connectionStatus(c: Ctx, id: string) {
  const { store, agent, account } = await ownedConnection(c, id);
  const [first, latest, milestone, access, destination] = await Promise.all([
    store.query(agent.pk, { prefix: 'post:', limit: 1 }),
    store.query(agent.pk, { prefix: 'post:', reverse: true, limit: 1 }),
    connectionMilestone(store, agent),
    sendingAccess(store, agent),
    personalDestination(store, agent.id, account.id),
  ]);
  const last = latest.items[0];
  const receipt = last && await readDeliveryStatus(store, { id: last.post_id, created_at: last.created_at });
  return {
    approved_at: agent.created_at,
    destination,
    ...access,
    first_send_received_at: first.items[0]?.created_at ?? null,
    ...milestone,
    last_attempt: last && receipt ? {
      message_id: last.post_id, accepted_at: last.created_at, status: receipt.status,
      provider_confirmation: receipt.provider_confirmation, test: last.test ?? null,
    } : null,
  };
}

agentConnections.get('/pending', async (c) => {
  const { store, account } = await personalOwner(c);
  const [pending, deleted] = await Promise.all([
    store.query(pendingKey(account.email), { reverse: true }),
    profile(store, 'auth:deleted:' + account.id),
  ]);
  const time = Date.now();
  return c.json({ items: pending.items.filter(row =>
    row.ttl * 1000 > time && (!row.existing_subject || row.existing_subject === account.id) &&
    !(deleted?.deleted_at >= row.created)
  ).map(row => ({
    request_id: row.request_id, agent_name: row.agent_name, email: account.email, expires_at: row.expires_at,
    status: Date.parse(row.expires_at) > time ? 'pending' : 'expired',
  })) });
});

agentConnections.post('/', async (c) => {
  const { email, agent_name } = await input(c, connectionRequestInput);
  const store = c.get('store');
  await rateLimit(store, 'connect-ip:' + sourceIp(c), 12, 3600);
  await rateLimit(store, 'connect-email:' + email, 3, 3600);
  await rateLimit(store, 'connect-daily-email:' + email, 6, 86400);
  await rateLimit(store, 'connect-global', 200, 86400);

  const poll = secret(), verification = secret(), seed = secret(), pk = pollKey(poll), request_id = uid();
  const created = Date.now(), ttl = Math.floor(created / 1000) + lifetime;
  const expires_at = new Date(ttl * 1000).toISOString();
  const existing = await profile(store, 'email:' + hash(email));
  const sendInvitation = await onboardingAllowed(store, email, existing) && !(await profile(store, suppressKey(email)));
  const code = sendInvitation && connectionEmailName(agent_name)
    ? randomInt(100_000_000).toString().padStart(8, '0') : undefined;
  const request = create(pk, 'meta', {
    status: 'pending', email, agent_name, request_id, ttl, expires_at, created,
    existing_subject: existing?.user_id, credential_seed: seed, credential_hash: hash(issuedKey(poll, seed)),
    ...(code && { approval_code_digest: codeDigest(poll, code).toString('hex'), code_attempts_left: codeAttemptLimit }),
  });
  const ops = [request];
  if (sendInvitation) {
    ops.push(
      create(pendingKey(email), request_id, {
        request_id, agent_name, expires_at, existing_subject: existing?.user_id, created, ttl: ttl + 86400,
      }),
      create(verifyKey(verification), 'meta', { request_pk: pk, ttl }),
      create('outbox', 'connection:' + request_id, {
        kind: 'agent_connection', request_pk: pk, verification_token: verification, approval_code: code, ttl,
      }),
    );
  }
  await store.write(ops);
  return c.json({ status: 'pending', poll_token: poll, request_id, expires_at, poll_interval_seconds: 5 }, 202);
});

agentConnections.post('/review', async (c) => {
  const { verification_token } = await input(c, connectionReviewInput);
  const { email, agent_name, agent_id, request_id, expires_at, status } = await forReview(c.get('store'), verification_token);
  return c.json({ email, agent_name, request_id, expires_at, scopes, status, ...(status === 'approved' && { agent_id }) });
});

async function approve(store: Store, request: Row) {
  if (request.status === 'approved') return request.agent_id as string;
  const emailPk = 'email:' + hash(request.email);
  const suppressionPk = suppressKey(request.email);
  const [binding, suppression] = await Promise.all([profile(store, emailPk), profile(store, suppressionPk)]);
  if (suppression) deliverySuppressed();
  if (!await onboardingAllowed(store, request.email, binding)) gone();
  if (request.existing_subject && binding?.user_id !== request.existing_subject) gone();
  const user = await identityForApprovedEmail(request.email, binding?.user_id);
  const tombstonePk = 'auth:deleted:' + user.id;
  const tombstone = await profile(store, tombstonePk);
  if (tombstone?.deleted_at >= request.created) gone();
  await provisionUser(store, user);
  return atomic(async () => {
    const current = await fresh(store, request.pk);
    if (current.status === 'approved') return current.agent_id as string;
    const [owner, account, deleted] = await Promise.all([
      profile(store, emailPk), required(store, userPk(user.id)), profile(store, tombstonePk),
    ]);
    if (owner?.user_id !== user.id || account.email !== user.email || deleted?.deleted_at >= current.created) gone();
    const [workspace, channel, member, sub, suppressed] = await Promise.all([
      required(store, wsPk(account.workspace_id)), required(store, channelPk(account.personal_channel_id)),
      store.get(wsPk(account.workspace_id), 'member:' + user.id),
      store.get(channelPk(account.personal_channel_id), 'sub:' + user.id), profile(store, suppressionPk),
    ]);
    if (member?.role !== 'owner' || workspace.personal_channel_id !== channel.id ||
        channel.purpose !== 'personal_inbox' || channel.owner_id !== user.id ||
        channel.workspace_id !== workspace.id || channel.visibility !== 'private') denied();
    if (suppressed) deliverySuppressed();
    if (!sub || sub.status !== 'active' || sub.frequency === 'none')
      fail(409, 'delivery_disabled', 'Email delivery is turned off for your Personal inbox. To receive updates, enable it in Channels, then return here and select Allow emails.');
    if (sub.email !== user.email || sub.subscriber_id !== user.id) denied();
    if (workspace.agent_count >= workspace.limits.agents) full('Workspace agent limit reached.');

    const created_at = now(), agentId = uid();
    const { credential, writes } = newAgentCredential(current.credential_hash, {
      name: 'Personal email credential', scopes, agent_id: agentId,
      workspace_id: workspace.id, created_at,
    });
    await store.write([
      guard(owner), guard(account), guard(channel), guard(member), guard(sub),
      { check: { pk: suppressionPk, sk: 'meta' }, if: 'absent' },
      { check: { pk: tombstonePk, sk: 'meta' }, if: deleted?.rev ?? 'absent' },
      update(workspace, { agent_count: workspace.agent_count + 1 }),
      create(agentPk(agentId), 'meta', { id: agentId, name: current.agent_name, description: '',
        integration_type: 'rest', workspace_id: workspace.id, channel_ids: [channel.id],
        status: 'active', created_at, connection_key_id: credential.id }),
      create(workspace.pk, 'agent:' + agentId, { agent_id: agentId }),
      create(agentPk(agentId), 'connection-delivery', { delivered_at: null, approved_email: current.email }),
      { del: { pk: pendingKey(current.email), sk: current.request_id } },
      ...writes,
      audit(workspace.id, user.id, 'agent.connection.approve', agentId),
      update(current, { status: 'approved', agent_id: agentId, channel_id: channel.id }),
    ]);
    return agentId;
  });
}

function deliverySuppressed(): never {
  return fail(409, 'delivery_suppressed', 'Email delivery to this address has been paused after a bounce or complaint. Contact support for help.');
}

agentConnections.post('/approve', async (c) => {
  const { verification_token } = await input(c, connectionReviewInput);
  const store = c.get('store');
  const agent_id = await approve(store, await forReview(store, verification_token));
  return c.json({ status: 'approved', agent_id });
});

agentConnections.post('/approve-code', async (c) => {
  const { poll_token, code } = await input(c, connectionCodeInput);
  const store = c.get('store');
  const presented = codeDigest(poll_token, code);
  const verified = await atomic(async () => {
    const row = await fresh(store, pollKey(poll_token));
    if (!row.approval_code_digest || row.code_attempts_left <= 0) return;
    const matches = timingSafeEqual(presented, Buffer.from(row.approval_code_digest, 'hex'));
    // Reserve the first successful verification or consume a failed attempt under
    // the same revision check. A retry can finish a previously verified request.
    if (!row.code_verified) {
      await store.write([update(row, matches
        ? { code_verified: true } : { code_attempts_left: row.code_attempts_left - 1 })]);
    }
    if (matches) return row;
  });
  if (!verified) fail(400, 'invalid_approval_code', 'Check the code in the connection email or use its confirmation link.');
  await approve(store, verified);
  return c.json({ status: 'approved' });
});

agentConnections.post('/poll', async (c) => {
  const { poll_token } = await input(c, connectionPollInput);
  const store = c.get('store'), request = await fresh(store, pollKey(poll_token));
  await rateLimit(store, 'connect-poll:' + request.request_id, 24, 60);
  if (request.status === 'pending') {
    c.header('Retry-After', '5');
    return c.json({ status: 'pending' }, 202);
  }
  const [key, agent] = await Promise.all([
    profile(store, 'key:' + request.credential_hash), profile(store, agentPk(request.agent_id)),
  ]);
  if (!key || !agent) gone();
  const state = personalKeyStatus(agent, key);
  if (state !== 'active') inactivePersonalKey(state, 410);
  return c.json({ status: 'connected', api_key: issuedKey(poll_token, request.credential_seed), agent_id: request.agent_id,
    channel_id: request.channel_id, scopes: effectiveScopes(agent, key.scopes) });
});

agentConnections.delete('/current', async (c) => {
  const store = c.get('store');
  await atomic(async () => {
    const actor = await bearer(c);
    if (!actor) unauthorized();
    const { agent, key } = actor;
    if (agent.connection_key_id !== key.id) denied();
    const workspace = await required(store, wsPk(agent.workspace_id));
    const credential = await store.get(agent.pk, 'cred:' + key.id);
    if (!credential || credential.credential_hash !== key.pk.slice('key:'.length)) denied();
    const revoked = { status: 'revoked', revoked_at: now() };
    await store.write([
      update(key, revoked), update(credential, revoked), update(agent, revoked),
      update(workspace, { agent_count: workspace.agent_count - 1 }),
      audit(workspace.id, agent.id, 'agent.connection.revoke', agent.id),
    ]);
  });
  return c.body(null, 204);
});
