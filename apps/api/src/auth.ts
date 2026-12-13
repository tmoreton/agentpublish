import { Hono, type MiddlewareHandler } from 'hono';
import { setCookie, getCookie } from 'hono/cookie';
import { z } from 'zod';
import {
  beginChallenge,
  digest,
  token,
  verifyChallenge,
  rotateRefresh,
  revokeRefresh,
  usingCognito,
} from './auth-provider.js';
import {
  atomic,
  input,
  fail,
  provisionUser,
  row,
  update,
  create,
  site,
} from './model.js';
import type { Ctx } from './model.js';
import { Conflict, type Store } from './store.js';
import type { Env, User } from './env.js';

// A remembered session is a separate opt-in at verification time. Rotating
// its provider refresh token never extends the original absolute expiry.
export const maxSessionDays = 90;
const trustedDevices = () => process.env.TRUSTED_DEVICES === 'true' ||
  (!usingCognito() && !process.env.AWS_LAMBDA_FUNCTION_NAME && process.env.TRUSTED_DEVICES !== 'false');
const DAY = 86400,
  cookieName = () =>
    site().startsWith('https:') ? '__Host-agentpublish' : 'agentpublish';
const cookieOptions = () => ({
  httpOnly: true,
  secure: site().startsWith('https:'),
  sameSite: 'Lax' as const,
  path: '/',
});
export const emailField = z.string().trim().toLowerCase().email().max(254);
export async function hasSignupInvitation(store: Store, email: string) {
  const beta = (process.env.BETA_EMAILS ?? '').toLowerCase().split(',').map((v) => v.trim());
  return beta.includes(email) || Boolean(await store.get('email:' + digest(email), 'meta')) ||
    ((await store.get('invited-email:' + digest(email), 'meta'))?.ttl ?? 0) > Date.now() / 1000 ||
    ((await store.query('contact-signup:' + digest(email), { reverse: true, limit: 1 })).items[0]?.ttl ?? 0) > Date.now() / 1000;
}
export function sourceIp(c: Ctx) {
  const env = c.env as { requestContext?: { http?: { sourceIp?: string } } } | undefined;
  return env?.requestContext?.http?.sourceIp || 'loopback';
}
const auth = new Hono<Env>();
export async function rateLimit(
  store: Store,
  bucket: string,
  max: number,
  windowSeconds: number,
) {
  const window = Math.floor(Date.now() / (1000 * windowSeconds)),
    pk = 'rate:' + digest(bucket) + ':' + window;
  await atomic(async () => {
    const old = await store.get(pk, 'meta');
    if ((old?.count ?? 0) >= max)
      fail(429, 'rate_limited', 'Too many requests. Try again later.');
    await store.write([
      old
        ? update(old, { count: old.count + 1 })
        : create(pk, 'meta', { count: 1, ttl: (window + 2) * windowSeconds }),
    ]);
  });
}
function clientError(err: unknown): never {
  if (
    [
      'CodeMismatchException',
      'ExpiredCodeException',
      'NotAuthorizedException',
      'UserNotFoundException',
    ].includes((err as Error).name)
  )
    fail(401, 'invalid_code', 'Check your code or request another.');
  if (
    [
      'TooManyRequestsException',
      'LimitExceededException',
      'TooManyFailedAttemptsException',
    ].includes((err as Error).name)
  )
    fail(429, 'rate_limited', 'Try again later.');
  throw err;
}
auth.post('/auth/start', async (c) => {
  const { email } = await input(c, z.object({ email: emailField }));
  const store = c.get('store');
  await rateLimit(store, 'otp:' + email, 5, 600);
  if (
    (process.env.PUBLIC_SIGNUP ?? (usingCognito() ? 'false' : 'true')) !==
      'true' &&
    !(await hasSignupInvitation(store, email))
  )
    fail(403, 'invite_required', 'This beta requires an invitation.');
  const challenge = token(), started = Math.floor(Date.now() / 1000);
  const result = await beginChallenge(email).catch(clientError);
  // Return the same window for sign-up and sign-in so timing metadata
  // cannot reveal whether the supplied email already has an account.
  const trusted_device_days = trustedDevices() ? maxSessionDays : undefined;
  const ttl = started + (usingCognito() && !trusted_device_days ? 180 : 600);
  await store.write([
    create('challenge:' + digest(challenge), 'meta', {
      ...result.payload,
      email,
      ttl,
      trusted_device_days,
      attempts: 0,
    }),
  ]);
  return c.json({ challenge, dev_code: result.dev_code,
    expires_at: new Date(ttl * 1000).toISOString(), trusted_device_days });
});
auth.post('/auth/verify', async (c) => {
  const { email, challenge, code, trusted_device } = await input(
    c,
    z.object({
      email: emailField,
      challenge: z.string().length(43),
      code: z.string().regex(/^\d{6,8}$/),
      trusted_device: z.boolean().optional(),
    }),
  );
  const store = c.get('store'),
    pk = 'challenge:' + digest(challenge);
  const record = await atomic(async () => {
    const r = await store.get(pk, 'meta');
    if (
      !r ||
      r.email !== email ||
      r.attempts >= 5 ||
      r.ttl * 1000 <= Date.now()
    )
      fail(401, 'invalid_code', 'Request a new code.');
    await store.write([update(r, { attempts: r.attempts + 1 })]);
    return r;
  });
  const { user, refresh } = await verifyChallenge(record, code).catch(
    clientError,
  );
  const session = token(),
    issued = Date.now(),
    maxAge = DAY * (trusted_device && trustedDevices() && record.trusted_device_days === maxSessionDays
      ? maxSessionDays : 30),
    ttl = Math.floor(issued / 1000) + maxAge;
  await provisionUser(store, user);
  await atomic(async () => {
    const used = await store.get(pk, 'meta');
    if (!used || used.ttl * 1000 <= Date.now()) fail(401, 'invalid_code', 'Code expired or already used.');
    await store.write([
      { del: { pk, sk: 'meta' }, if: used.rev },
      create('session:' + digest(session), 'meta', {
        user,
        refresh,
        issued,
        checked_at: issued,
        ttl,
      }),
    ]);
  });
  setCookie(c, cookieName(), session, { ...cookieOptions(), maxAge });
  return c.json({ user });
});
async function loadSession(c: Ctx, force = false): Promise<User | undefined> {
  const raw = getCookie(c, cookieName());
  if (!raw || raw.length !== 43) return;
  const store = c.get('store'),
    pk = 'session:' + digest(raw),
    record = await store.get(pk, 'meta');
  if (!record || record.ttl * 1000 <= Date.now()) return;
  const deleted = await store.get('auth:deleted:' + record.user.id, 'meta');
  if (deleted && deleted.deleted_at >= record.issued) return;
  if (force || Date.now() - record.checked_at > 45 * 60 * 1000) {
    // Serialize refresh-token rotation across tabs and simultaneous Lambda invocations.
    if (record.refresh_until > Date.now()) return record.user;
    const lease = token();
    try {
      await store.write([
        update(record, {
          refresh_lease: lease,
          refresh_until: Date.now() + 30000,
        }),
      ]);
    } catch (e) {
      if (e instanceof Conflict) return (await store.get(pk, 'meta'))?.user;
      throw e;
    }
    const owned = await store.get(pk, 'meta');
    if (owned?.refresh_lease !== lease) return owned?.user;
    try {
      const result = owned.refresh
        ? await rotateRefresh(owned.refresh)
        : { user: owned.user, refresh: undefined };
      if (result.user.id !== owned.user.id) return;
      await store.write([
        update(owned, {
          ...result,
          checked_at: Date.now(),
          refresh_lease: null,
          refresh_until: 0,
        }),
      ]);
      return result.user;
    } catch (e) {
      if (e instanceof Conflict) return (await store.get(pk, 'meta'))?.user;
      if (
        ['NotAuthorizedException', 'UserNotFoundException'].includes(
          (e as Error).name,
        )
      ) {
        await store
          .write([{ del: { pk, sk: 'meta' }, if: owned.rev }])
          .catch((error) => {
            if (!(error instanceof Conflict)) throw error;
          });
        return;
      }
      throw e;
    }
  }
  return record.user;
}
export const sessions: MiddlewareHandler<Env> = async (c, next) => {
  c.set(
    'user',
    c.req.header('Authorization') ? undefined : await loadSession(c),
  );
  await next();
};
auth.post('/auth/refresh', async (c) => {
  const user = await loadSession(c, true);
  if (!user) fail(401, 'unauthorized', 'Sign in again.');
  return c.json({ user });
});
auth.post('/auth/logout', async (c) => {
  const raw = getCookie(c, cookieName());
  if (raw) {
    const pk = 'session:' + digest(raw),
      store = c.get('store'),
      r = await store.get(pk, 'meta');
    if (r) {
      await store.write([{ del: { pk, sk: 'meta' } }]);
      if (r.refresh) await revokeRefresh(r.refresh).catch(clientError);
    }
  }
  setCookie(c, cookieName(), '', { ...cookieOptions(), maxAge: 0 });
  return c.json({ status: 'signed_out' });
});
export { auth };
