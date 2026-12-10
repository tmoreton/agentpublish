// Controlled production worker benchmark. Only the message transport and queue
// are replaced. Local SQLite executes the same transactions and indexed queries.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { LocalStore, type Op } from '../apps/api/src/store.js';
import { Delivery, type Job } from '../apps/api/src/delivery.js';

process.env.MONTHLY_AGENT_EMAIL_LIMIT = '10000';

for (const subscribers of [1000, 10000]) {
  const store = new LocalStore(),
    queue: Job[] = [],
    delivered = new Set<string>();
  const created_at = new Date().toISOString(),
    workspace_id = 'w',
    channel_id = 'c';
  await store.write([
    { put: { pk: 'workspace:w', sk: 'meta', id: 'w', limits: { monthly_emails: subscribers } } },
    { put: { pk: 'channel:c', sk: 'meta', id: 'c', workspace_id, name: 'Weekly research' } },
    {
      put: {
        pk: 'post:p',
        sk: 'meta',
        id: 'p',
        workspace_id,
        channel_id,
        created_at,
        title: 'Synthetic fixture',
        agent_id: 'synthetic-publisher',
        priority: 'normal',
      },
    },
    { put: { pk: 'outbox', sk: 'p', kind: 'post', post_id: 'p', workspace_id, channel_id, created_at } },
  ]);
  for (let first = 0; first < subscribers; first += 100) {
    const batch: Op[] = [];
    for (let i = first; i < Math.min(first + 100, subscribers); i++)
      batch.push({
        put: {
          pk: 'channel:c',
          sk: 'sub:' + i,
          id: 'subscription-' + i,
          workspace_id,
          channel_id,
          subscriber_id: String(i),
          created_at,
          email: i + '@example.invalid',
          status: 'active',
          frequency: 'instant',
          push: false,
        },
      });
    await store.write(batch);
  }
  let peak = 0,
    processed = 0;
  const worker = new Delivery(store, {
    now: Date.now,
    enqueue: async (jobs) => {
      queue.push(...jobs);
      peak = Math.max(peak, queue.length);
    },
    mail: async (email) => {
      assert.ok(!delivered.has(email));
      delivered.add(email);
    },
    push: async () => {},
  });
  const start = performance.now();
  await worker.run({ kind: 'outbox', id: 'p' });
  while (queue.length) {
    await worker.run(queue.shift()!);
    processed++;
  }
  const seconds = (performance.now() - start) / 1000;
  assert.equal(delivered.size, subscribers);
  console.log(
    JSON.stringify({
      transport: 'simulated',
      subscribers,
      processed_jobs: processed,
      delivered: delivered.size,
      errors: 0,
      peak_queue_backlog: peak,
      seconds: +seconds.toFixed(3),
      deliveries_per_second: Math.round(subscribers / seconds),
    }),
  );
  store.close();
}
