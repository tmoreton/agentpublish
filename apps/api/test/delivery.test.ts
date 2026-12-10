import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalStore, type Store, type Row } from '../src/store.js';
import { Delivery, type Job } from '../src/delivery.js';
import { formatMail, nextDigest, type Mail } from '../src/delivery-format.js';
import { suppressFeedback } from '../src/delivery-lambda.js';
import { browserEndpoint } from '../src/delivery-push.js';
import { deliveryRoutes } from '../src/delivery-routes.js';
import { Hono } from 'hono';
import type { Env } from '../src/env.js';

async function seed(store: Store, users: string[], frequency: string) {
  const created_at = '2026-12-01T00:00:00.000Z',
    workspace_id = 'ws',
    channel_id = 'ch';
  const rows: Row[] = [
    { pk: 'workspace:ws', sk: 'meta', id: 'ws', limits: { monthly_emails: 100 } },
    {
      pk: 'channel:ch',
      sk: 'meta',
      id: channel_id,
      name: 'Research',
      workspace_id,
      subscriber_count: users.length,
    },
    {
      pk: 'post:p',
      sk: 'meta',
      id: 'p',
      channel_id,
      workspace_id,
      created_at,
      priority: 'important',
      title: 'Release',
      summary: 'Complete',
      content: '## Tests',
      blocks: [{ type: 'metric', label: 'Passed', value: 42 }],
    },
    { pk: 'outbox', sk: 'p', kind: 'post', post_id: 'p', channel_id, workspace_id, created_at },
    ...users.map((id) => ({
      pk: 'channel:ch',
      sk: 'sub:' + id,
      id: 'sub-' + id,
      email: id + '@example.invalid',
      subscriber_id: id,
      channel_id,
      workspace_id,
      frequency,
      timezone: 'America/New_York',
      push: false,
      status: 'active',
      created_at,
    })),
  ];
  await store.write(rows.map((put) => ({ put })));
}
async function setup(frequency = 'instant', users = ['one', 'two']) {
  const store = new LocalStore(),
    sent: { to: string; mail: Mail }[] = [],
    queue: Job[] = [],
    pushes: string[] = [];
  await seed(store, users, frequency);
  let clock = Date.parse('2026-12-02T09:00:00Z');
  const worker = new Delivery(store, {
    enqueue: async (jobs) => {
      queue.push(...jobs);
    },
    mail: async (to, mail) => {
      sent.push({ to, mail });
    },
    push: async (user) => {
      pushes.push(user);
    },
    now: () => clock,
  });
  const drain = async () => {
    while (queue.length) await worker.run(queue.shift()!);
  };
  return {
    worker,
    sent,
    queue,
    pushes,
    store,
    drain,
    setClock: (n: number) => {
      clock = n;
    },
  };
}
test('fan-out tolerates queue failures, duplicate deliveries, and disconnected users', async () => {
  const { worker, store, drain, sent, queue } = await setup();
  const original = worker.io.enqueue;
  worker.io.enqueue = async () => {
    throw new Error('queue unavailable');
  };
  await assert.rejects(worker.run({ kind: 'outbox', id: 'p' }));
  assert.ok(await store.get('outbox', 'p'));
  worker.io.enqueue = original;
  await worker.run({ kind: 'outbox', id: 'p' });
  assert.equal(queue.length, 2);
  queue.push(...queue);
  const unsub = (await store.get('channel:ch', 'sub:two'))!;
  await store.write([{ put: { ...unsub, status: 'unsubscribed' }, if: unsub.rev }]);
  await drain();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'one@example.invalid');
  assert.match(sent[0].mail.text, /Passed 42/);
  const token = sent[0].mail.unsubscribe!.split('/').at(-1);
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('store', store);
    await next();
  });
  app.route('/', deliveryRoutes);
  assert.equal((await app.request('/unsubscribe/' + token)).status, 200);
  assert.equal((await store.get('channel:ch', 'sub:one'))?.status, 'active');
  assert.equal((await app.request('/unsubscribe/' + token, { method: 'POST' })).status, 200);
  assert.equal((await store.get('channel:ch', 'sub:one'))?.status, 'unsubscribed');
  assert.equal((await app.request('/unsubscribe/' + token, { method: 'POST' })).status, 200);
});
test('temporary sender failure retries without charging twice or sending twice after completion', async () => {
  const { worker, store, queue, sent } = await setup('instant', ['one']);
  await worker.run({ kind: 'outbox', id: 'p' });
  const original = worker.io.mail;
  worker.io.mail = async () => {
    throw new Error('sender unavailable');
  };
  await assert.rejects(worker.run(queue[0]));
  worker.io.mail = original;
  await worker.run(queue[0]);
  await worker.run(queue[0]);
  assert.equal(sent.length, 1);
  assert.equal((await store.get('workspace:ws', 'email-count:2026-12'))?.count, 1);
});
for (const frequency of ['daily', 'weekly'] as const)
  test(
    frequency + ' groups multiple channels per recipient, honors timezone, retries and delivers once',
    async () => {
      const { worker, store, drain, sent, setClock } = await setup(frequency, ['one']);
      const sub = (await store.get('channel:ch', 'sub:one'))!;
      const post = (await store.get('post:p', 'meta'))!;
      await store.write([
        { put: { pk: 'channel:two', sk: 'meta', id: 'two', name: 'Engineering', workspace_id: 'ws' } },
        { put: { ...sub, pk: 'channel:two', id: 'sub-two', channel_id: 'two' } },
        { put: { ...post, pk: 'post:q', id: 'q', channel_id: 'two', title: 'Other' } },
      ]);
      const job: Job = { kind: 'recipient', user: 'one', post: 'q', channel: 'two', subscription: 'sub-two' };
      await worker.run(job);
      await worker.run(job);
      await worker.run({ kind: 'outbox', id: 'p' });
      await drain();
      const when = nextDigest(Date.parse('2026-12-02T09:00:00Z'), frequency, 'America/New_York');
      setClock(when - 1000);
      await worker.dispatch();
      await drain();
      assert.equal(sent.length, 0);
      setClock(when);
      await worker.dispatch();
      await drain();
      await worker.dispatch();
      await drain();
      assert.equal(sent.length, 1);
      assert.match(sent[0].mail.subject, /2 updates/);
      assert.match(sent[0].mail.text, /Research/);
      assert.match(sent[0].mail.text, /Engineering/);
    },
  );
test('DST, fractional offsets and Monday dispatch use local time', () => {
  const next = (date: string, freq: 'daily' | 'weekly', zone: string) =>
    new Date(nextDigest(Date.parse(date), freq, zone)).toISOString();
  assert.equal(next('2026-03-07T16:00Z', 'daily', 'America/New_York'), '2026-03-08T12:00:00.000Z');
  assert.equal(next('2026-10-31T17:00Z', 'daily', 'America/New_York'), '2026-11-01T13:00:00.000Z');
  assert.equal(next('2026-12-06T08:00Z', 'weekly', 'Asia/Kathmandu'), '2026-12-07T02:15:00.000Z');
});
test('permanent bounces and complaints suppress recipients; a transient bounce can recover', async () => {
  const { worker, store, drain, sent } = await setup('instant', ['bounce', 'complaint', 'ok']);
  for (const [user, type] of [
    ['bounce', 'Permanent'],
    ['ok', 'Transient'],
  ]) {
    await suppressFeedback(store, {
      eventType: 'Bounce',
      bounce: { bounceType: type, bouncedRecipients: [{ emailAddress: user + '@example.invalid' }] },
    });
  }
  await suppressFeedback(store, {
    eventType: 'Complaint',
    complaint: { complainedRecipients: [{ emailAddress: 'Complaint@example.invalid' }] },
  });
  await worker.run({ kind: 'outbox', id: 'p' });
  await drain();
  assert.deepEqual(
    sent.map((s) => s.to),
    ['ok@example.invalid'],
  );
});
test('workspace allowance limits mail and push requires explicit opt-in', async () => {
  const { worker, store, drain, sent, pushes } = await setup();
  await store.write([{ put: { pk: 'workspace:ws', sk: 'meta', limits: { monthly_emails: 1 } } }]);
  const sub = (await store.get('channel:ch', 'sub:two'))!;
  await store.write([{ put: { ...sub, push: true } }]);
  await worker.run({ kind: 'outbox', id: 'p' });
  await drain();
  assert.equal(sent.length, 1);
  assert.deepEqual(pushes, ['two']);
});
test('push registration only accepts supported browser endpoints and email escapes untrusted content', () => {
  assert.ok(browserEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
  assert.ok(browserEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc'));
  assert.equal(browserEndpoint('http://127.0.0.1/private'), false);
  assert.equal(browserEndpoint('https://fcm.googleapis.com.unrelated.example/abc'), false);
  const row = { pk: 'x', sk: 'x' };
  const output = formatMail(
    [
      {
        channel: { ...row, name: 'Demo' },
        post: { ...row, id: 'id', title: '<example>', priority: 'normal', content: '<illustration>' },
        sub: row,
      },
    ],
    'instant',
    'https://example.org/unsub',
  );
  assert.match(output.html!, /&lt;example&gt;/);
  assert.ok(!output.html!.includes('<illustration>'));
});
test('per-post receipts distinguish local simulation, provider submission and asynchronous remote outcomes', async () => {
  const { worker, store, drain } = await setup('instant', ['one']);
  worker.io.simulated = false;
  worker.io.mail = async () => ({ status: 'submitted', messageId: 'ses-message-123' });
  const status = async () => (await store.query('post:p', { prefix: 'delivery:' })).items[0]?.status;
  await worker.run({ kind: 'outbox', id: 'p' });
  assert.equal(await status(), 'queued');
  await drain();
  assert.equal(await status(), 'submitted');
  await suppressFeedback(store, { eventType: 'Delivery', mail: { messageId: 'ses-message-123' } });
  assert.equal(await status(), 'delivered');
  await suppressFeedback(store, {
    eventType: 'Bounce',
    mail: { messageId: 'ses-message-123' },
    bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: 'one@example.invalid' }] },
  });
  assert.equal(await status(), 'bounced');
  await suppressFeedback(store, { eventType: 'Delivery', mail: { messageId: 'ses-message-123' } });
  assert.equal(await status(), 'bounced');
  const simulated = await setup('instant', ['other']);
  simulated.worker.io.mail = async () => ({ status: 'simulated', messageId: 'simulated-message' });
  await simulated.worker.run({ kind: 'outbox', id: 'p' });
  await simulated.drain();
  await suppressFeedback(simulated.store, {
    eventType: 'Delivery',
    mail: { messageId: 'simulated-message' },
  });
  assert.equal(
    (await simulated.store.query('post:p', { prefix: 'delivery:' })).items[0]?.status,
    'simulated',
  );
});
