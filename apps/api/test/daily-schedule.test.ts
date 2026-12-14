import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { dailyWindow } from '../src/daily-schedule.js';
import { LocalStore } from '../src/store.js';

const schedule = { timezone: 'America/New_York', expected_time: '01:30', grace_minutes: 15 };
const starts_at = '2026-01-01T00:00:00.000Z';

test('daily reports use one window across a repeated hour and shift a skipped time forward', () => {
  const fold = dailyWindow({ ...schedule, starts_at }, Date.parse('2026-11-01T06:35:00Z'));
  assert.equal(fold.expected_at, '2026-11-01T05:30:00.000Z');
  assert.equal(fold.next_expected_at, '2026-11-02T06:30:00.000Z');
  const gap = dailyWindow({ ...schedule, expected_time: '02:30', starts_at }, Date.parse('2026-03-08T07:31:00Z'));
  assert.equal(gap.expected_at, '2026-03-08T07:30:00.000Z');
  assert.equal(gap.next_expected_at, '2026-03-09T06:30:00.000Z');
});

test('daily monitoring follows original routine acceptance, late arrivals and receipt failures', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-01T04:59:00Z') });
  const store = new LocalStore();
  t.after(() => store.close());
  const app = createApp(store);
  const email = 'scheduled@example.test';
  const call = (path: string, method: string, body?: unknown, headers?: Record<string, string>) =>
    app.request(path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  async function login(address: string) {
    const challenge = await (await call('/auth/start', 'POST', { email: address })).json();
    const login = await call('/auth/verify', 'POST', { email: address, challenge: challenge.challenge, code: challenge.dev_code });
    assert.equal(login.status, 200);
    return { Cookie: login.headers.get('set-cookie')!.split(';')[0] };
  }
  process.env.PUBLIC_SIGNUP = 'true';
  process.env.PUBLIC_AGENT_ONBOARDING = 'true';
  const owner = await login(email), other = await login('other@example.test');
  const start = await (await call('/v1/agent-connections', 'POST', { email, agent_name: 'Reddit Research Digest' })).json();
  const event = await store.get('outbox', 'connection:' + start.request_id);
  assert.equal((await call('/v1/agent-connections/approve-code', 'POST', { poll_token: start.poll_token, code: event!.approval_code })).status, 200);
  const sender = await (await call('/v1/agent-connections/poll', 'POST', { poll_token: start.poll_token })).json();
  const auth = { Authorization: 'Bearer ' + sender.api_key };
  const path = '/v1/agents/' + sender.agent_id + '/daily-schedule';
  const read = async () => {
    const r = await call(path, 'GET', undefined, owner);
    assert.equal(r.status, 200);
    return r.json();
  };
  const send = async (id: string, isTest = false) => {
    const r = await call('/v1/email/send', 'POST', { subject: 'Digest', content: 'Sample markdown', idempotency_key: id, ...(isTest && { test: true }) }, auth);
    assert.equal(r.status, 202);
    return (await r.json()).message_id;
  };
  assert.deepEqual(await read(), { schedule: null });
  assert.equal((await call(path, 'PUT', schedule, other)).status, 404);
  assert.equal((await call(path, 'PUT', schedule, auth)).status, 403);
  for (const bad of [{ timezone: 'Mars/Lunar' }, { timezone: '-05:00' }, { timezone: 'PST' }, { expected_time: '25:00' }, { grace_minutes: -1 }])
    assert.equal((await call(path, 'PUT', { ...schedule, ...bad }, owner)).status, 400);
  assert.equal((await call(path, 'PUT', { ...schedule, timezone: 'US/Eastern' }, owner)).status, 200);
  assert.equal((await read()).schedule.timezone, 'US/Eastern');
  assert.equal((await call(path, 'PUT', schedule, owner)).status, 200);
  assert.equal((await read()).state, 'upcoming');
  const old = await send('previous-window');
  t.mock.timers.setTime(Date.parse('2026-11-01T05:32:00Z'));
  await send('verification', true);
  assert.equal(await send('previous-window'), old);
  assert.equal((await read()).state, 'waiting');
  t.mock.timers.setTime(Date.parse('2026-11-01T05:46:00Z'));
  assert.equal((await read()).state, 'missed');
  assert.equal((await read()).last_accepted.message_id, old);
  // Saving the same configuration during the missed window must preserve its history.
  await call(path, 'PUT', schedule, owner);
  assert.equal((await read()).state, 'missed');
  const late = await send('daily-run');
  const result = await read();
  assert.equal(result.state, 'late');
  assert.equal(result.receipt.message_id, late);
  assert.equal(result.receipt.status, 'queued');
  assert.equal(result.last_accepted.message_id, late);
  await store.write([{ del: { pk: 'outbox', sk: late } }, { put: { pk: 'post:' + late, sk: 'delivery:test-fixture', status: 'bounced' } }]);
  assert.equal((await read()).receipt.status, 'bounced');

  t.mock.timers.setTime(Date.parse('2026-11-02T06:33:00Z'));
  assert.equal(await send('daily-run'), late);
  // A fresh human session can see yesterday's acceptance but today's empty window.
  Object.assign(owner, await login(email));
  assert.equal((await read()).state, 'waiting');
  const today = await send('next-daily-run');
  assert.equal((await read()).state, 'received');
  assert.equal((await read()).receipt.message_id, today);
  assert.equal((await call(path, 'DELETE', {}, owner)).status, 204);
  assert.deepEqual(await read(), { schedule: null });
});
