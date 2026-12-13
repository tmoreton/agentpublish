import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Row, Store } from './store.js';
import { Delivery, digest, type Job } from './delivery.js';
import { sendPush } from './delivery-push.js';

export function localDelivery(store: Store) {
  const directory = resolve(process.env.LOCAL_MAIL_DIR || '.local/mail');
  const worker = new Delivery(store, {
    now: Date.now,
    async enqueue(jobs) {
      if (jobs.length)
        await store.write(
          jobs.map((job) => ({
            put: { pk: 'local:queue', sk: new Date().toISOString() + ':' + randomUUID(), job },
          })),
        );
    },
    async mail(email, mail, id) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(
        resolve(directory, digest(id) + '.json'),
        JSON.stringify({ to: email, ...mail, ...(mail.thread && { messageId: '<' + digest(id) + '@local.amazonses.com>' }) }, null, 2),
        { mode: 0o600 },
      );
      return { status: 'simulated', messageId: digest(id) };
    },
    push: (user, post) => sendPush(store, user, post),
  });
  async function drain() {
    const jobs = await store.query('local:queue', { before: new Date().toISOString() + '~', limit: 40 });
    for (const row of jobs.items) {
      try {
        await worker.run(row.job as Job);
        await store.write([{ del: { pk: row.pk, sk: row.sk }, if: row.rev }]);
      } catch {
        const attempts = (row.attempts ?? 0) + 1;
        const retry: Row = {
          pk: attempts >= 8 ? 'local:dead' : 'local:queue',
          sk: new Date(Date.now() + Math.min(60_000, 500 * 2 ** attempts)).toISOString() + ':' + randomUUID(),
          attempts,
          job: row.job,
        };
        await store.write([{ del: { pk: row.pk, sk: row.sk }, if: row.rev }, { put: retry }]);
      }
    }
  }
  return { worker, drain };
}
export function startLocalDelivery(store: Store) {
  if (process.env.TABLE_NAME || process.env.AWS_LAMBDA_FUNCTION_NAME)
    throw new Error('Local delivery requires local storage.');
  const { worker, drain } = localDelivery(store);
  let running = false,
    nextDue = 0;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      if (Date.now() >= nextDue) {
        await worker.dispatch();
        nextDue = Date.now() + 30_000;
      } else await worker.run({ kind: 'recovery' });
      await drain();
    } catch {
      console.error('Local delivery dispatcher will retry.');
    } finally {
      running = false;
    }
  }, 1000);
  timer.unref();
  return () => clearInterval(timer);
}
