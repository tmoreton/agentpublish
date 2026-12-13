import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { hash, profile, update } from '../src/model.js';
import { LocalStore } from '../src/store.js';

test('longer sign-in requires opt-in and an eligible challenge; rotating cannot extend it', async t => {
  const store = new LocalStore(), app = createApp(store);
  t.after(() => store.close());
  const email = 'returning@example.test';
  const post = (path: string, body: object, cookie = '') => app.request(path, {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const start = async () => {
    const result = await (await post('/auth/start', { email })).json();
    assert.ok(Date.parse(result.expires_at) > Date.now());
    return { email, challenge: result.challenge, code: result.dev_code, days: result.trusted_device_days };
  };
  const signIn = async (trusted: boolean, days: number, pending = start()) => {
    const { days: available, ...input } = await pending;
    const body = trusted ? { ...input, trusted_device: true } : input;
    const result = await post('/auth/verify', body);
    assert.equal(result.status, 200);
    const header = result.headers.get('set-cookie')!;
    assert.ok(header.includes('Max-Age=' + days * 86400));
    const cookie = header.split(';')[0];
    const key = 'session:' + hash(cookie.split('=')[1]);
    const session = await profile(store, key);
    assert.equal(session!.ttl - Math.floor(session!.issued / 1000), days * 86400);
    assert.equal((await post('/auth/verify', body)).status, 401);
    return { key, cookie, available, session: session! };
  };
  process.env.TRUSTED_DEVICES = 'false';
  const legacy = await start();
  assert.equal(legacy.days, undefined);
  await signIn(true, 30);
  process.env.TRUSTED_DEVICES = 'true';
  await signIn(true, 30, Promise.resolve(legacy));
  const regular = await signIn(false, 30);
  const remembered = await signIn(true, 90);
  assert.equal(remembered.available, 90);
  assert.equal((await post('/auth/refresh', {}, remembered.cookie)).status, 200);
  assert.equal((await profile(store, remembered.key))!.ttl, remembered.session.ttl);
  assert.equal((await post('/auth/logout', {}, remembered.cookie)).status, 200);
  assert.equal((await post('/auth/refresh', {}, remembered.cookie)).status, 401);
  assert.equal((await post('/auth/refresh', {}, regular.cookie)).status, 200);
  const stale = await profile(store, regular.key);
  await store.write([update(stale!, { ttl: Math.floor(Date.now() / 1000) - 1 })]);
  assert.equal((await post('/auth/refresh', {}, regular.cookie)).status, 401);
});

test('deleting an account invalidates all remembered sessions through the full session lifetime', async t => {
  process.env.TRUSTED_DEVICES = 'true';
  const store = new LocalStore(), app = createApp(store);
  t.after(() => store.close());
  const email = 'deleted@example.test';
  const request = (path: string, body: object, cookie = '', method = 'POST') => app.request(path, {
    method, headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const start = await (await request('/auth/start', { email })).json();
  const response = await request('/auth/verify', { email, challenge: start.challenge, code: start.dev_code, trusted_device: true });
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  const { user } = await response.json();
  assert.equal((await request('/v1/me', { confirm: email }, cookie, 'DELETE')).status, 204);
  const deleted = await profile(store, 'auth:deleted:' + user.id);
  assert.ok(deleted!.ttl > Date.now() / 1000 + 90 * 86400);
  assert.equal((await request('/auth/refresh', {}, cookie)).status, 401);
});
