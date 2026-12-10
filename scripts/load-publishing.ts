import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createApp } from '../apps/api/src/app.js';
import { LocalStore } from '../apps/api/src/store.js';

// Exercise the real API handler and isolated SQLite store. No network or email.
process.env.PUBLIC_SIGNUP = 'true';
process.env.AGENT_POSTS_PER_MINUTE = '1200';
process.env.MONTHLY_POST_LIMIT = '1100';
delete process.env.COGNITO_CLIENT_ID;
const store = new LocalStore(),
  app = createApp(store);
async function request(
  path: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const email = 'load-test@example.test';
const challenge = await (await request('/auth/start', 'POST', { email })).json();
const login = await request('/auth/verify', 'POST', {
  email,
  challenge: challenge.challenge,
  code: challenge.dev_code,
});
assert.equal(login.status, 200);
const cookie = { Cookie: login.headers.get('set-cookie')!.split(';')[0] };
const channel = await (
  await request('/v1/channels', 'POST', { name: 'Load fixture' }, cookie)
).json();
const agent = await (
  await request('/v1/agents', 'POST', { name: 'Benchmark', channel_ids: [channel.id] }, cookie)
).json();
const credential = await (
  await request('/v1/agents/' + agent.id + '/credentials', 'POST', {}, cookie)
).json();
const auth = { Authorization: 'Bearer ' + credential.secret };
const stats = (times: number[]) => {
  const sorted = [...times].sort((a, b) => a - b);
  return Object.fromEntries(
    [50, 95, 99].map((n) => [
      'p' + n + '_ms',
      +sorted[Math.ceil((n * sorted.length) / 100) - 1].toFixed(2),
    ]),
  );
};
const timings: number[] = [],
  statuses: Record<number, number> = {};
const start = performance.now();
for (let batch = 0; batch < 10; batch++) {
  await Promise.all(
    Array.from({ length: 100 }, async (_, i) => {
      const t = performance.now(),
        id = batch * 100 + i;
      const res = await request(
        '/v1/posts',
        'POST',
        {
          channel: channel.id,
          title: 'Synthetic result ' + id,
          content: 'Synthetic payload',
          type: 'result',
          idempotency_key: 'load-' + id,
        },
        auth,
      );
      await res.arrayBuffer();
      timings.push(performance.now() - t);
      statuses[res.status] = (statuses[res.status] ?? 0) + 1;
    }),
  );
}
const elapsed = performance.now() - start,
  feedTimes: number[] = [];
for (let i = 0; i < 40; i++) {
  const t = performance.now(),
    result = await request('/v1/feed?limit=30', 'GET', undefined, cookie);
  assert.equal(result.status, 200);
  assert.equal((await result.json()).items.length, 30);
  feedTimes.push(performance.now() - t);
}
const pending = (await store.query('outbox', { limit: 1000 })).items.length;
console.log(
  JSON.stringify(
    {
      transport: 'in-process HTTP requests',
      storage: 'SQLite memory',
      posts: 1000,
      concurrency: 100,
      statuses,
      posts_per_second: +(1e6 / elapsed).toFixed(1),
      publish: stats(timings),
      feed: stats(feedTimes),
      pending_distribution_events: pending,
    },
    null,
    2,
  ),
);
store.close();
assert.equal(statuses[201], 1000);
assert.equal(pending, 1000);
