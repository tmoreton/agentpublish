import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { getRequestListener } from '@hono/node-server';
import { createApp } from '../src/app.js';
import { Delivery, type Job } from '../src/delivery.js';
import type { Mail } from '../src/delivery-format.js';
import { LocalStore } from '../src/store.js';

test('a restarted scheduled sender reuses one approved connection and recovers a timed-out send', async t => {
  process.env.PUBLIC_AGENT_ONBOARDING = 'true';
  delete process.env.COGNITO_CLIENT_ID;
  const store = new LocalStore();
  t.after(() => store.close());
  const app = createApp(store);
  const sent: { to: string; mail: Mail }[] = [];
  const jobs: Job[] = [];
  const worker = new Delivery(store, {
    simulated: true, now: Date.now,
    async enqueue(batch) { jobs.push(...batch); },
    async mail(to, mail) { sent.push({ to, mail }); return { status: 'simulated' }; },
    async push() { assert.fail('This connection is email-only'); },
  });
  async function deliver() {
    await worker.run({ kind: 'recovery' });
    while (jobs.length) await worker.run(jobs.shift()!);
  }
  let timedOutId: string | undefined;
  let pythonSends: { payload: string; messageId: string }[] | undefined;
  const prefix = '/custom/api';
  const server = createServer(getRequestListener(async (request, { incoming }) => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(prefix + '/')) return new Response(null, { status: 404 });
    url.pathname = url.pathname.slice(prefix.length);
    const isSend = url.pathname === '/v1/email/send';
    const payload = isSend && pythonSends ? await request.clone().text() : undefined;
    const response = await app.fetch(new Request(url, request));
    // Simulate a gateway timing out after the application committed the email and outbox entry.
    if (isSend && response.status === 202 && !timedOutId) {
      timedOutId = (await response.json()).message_id;
      return new Response(null, { status: 504 });
    }
    if (pythonSends && payload && response.status === 202) {
      pythonSends.push({ payload, messageId: (await response.clone().json()).message_id });
      if (pythonSends.length === 1) incoming.socket.destroy();
    }
    return response;
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port + prefix;
  const dir = await mkdtemp(join(tmpdir(), 'scheduled-digest-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const binary = fileURLToPath(new URL('../../../packages/cli/bin/agentfeed.mjs', import.meta.url));
  const file = join(dir, 'connection.json');
  const saved = ['--credential-file', file];
  // Every invocation is a fresh process. Only setup and the environment-injection test set any variables.
  function cli(args: string[], input = '', env: NodeJS.ProcessEnv = {}) {
    const run = promisify(execFile)(process.execPath, [binary, ...args], { cwd: dir, env });
    run.child.stdin!.end(input);
    return run;
  }

  const email = 'digest-owner@example.test';
  const pending = await cli(['connect', ...saved, '--email', email, '--name', 'Reddit Research Digest', '--no-wait'],
    '', { AGENTPUBLISH_API: base });
  assert.equal(JSON.parse(pending.stdout).status, 'pending');
  await deliver();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, email);
  const code = sent[0].mail.text.match(/^([0-9]{8})$/m)?.[1];
  assert.ok(code);
  const confirmed = await cli(['confirm', ...saved], code + '\n');
  assert.equal(JSON.parse(confirmed.stdout).status, 'connected');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const config = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(config.api, base + '/');
  assert.ok(!confirmed.stdout.includes(config.api_key));

  const report = '## Sample findings\n\nA saved Reddit research digest.';
  const send = ['email', ...saved, '--title', 'Daily digest', '--file', '-', '--idempotency-key', 'reddit:2026-12-10'];
  await assert.rejects(cli(send, report), /504.*same content, options and idempotency key/);
  assert.ok(timedOutId);
  await deliver();
  const replay = JSON.parse((await cli(send, report)).stdout);
  assert.equal(replay.message_id, timedOutId);
  const receipt = JSON.parse((await cli(['delivery', ...saved, replay.message_id])).stdout);
  assert.equal(receipt.status, 'simulated');
  assert.equal(receipt.provider_confirmation, false);
  assert.equal(receipt.message_id, timedOutId);
  await assert.rejects(cli(send, 'Changed after retry'), /409.*Retry the original payload and key/);
  await deliver();
  assert.deepEqual(sent.map(({ to, mail }) => [to, mail.subject]), [
    [email, 'An agent wants to email you'], [email, 'Daily digest'],
  ]);

  const injected = { AGENTPUBLISH_API: config.api, AGENTPUBLISH_API_KEY: config.api_key };
  const testSend = ['email', '--test', '--title', 'Connection test', '--file', '-', '--idempotency-key', 'verify:restart'];
  const sample = JSON.parse((await cli(testSend, 'Sample data for connection setup.', injected)).stdout);
  await deliver();
  assert.equal(sent.at(-1)?.to, email);
  assert.equal(JSON.parse((await cli(['delivery', sample.message_id], '', injected)).stdout).status, 'simulated');

  const python = fileURLToPath(new URL('../../../integrations/python/scheduled_digest.py', import.meta.url));
  const digest = join(dir, 'saved-digest.md');
  await writeFile(digest, report);
  const runDigest = (...args: string[]) => promisify(execFile)('python3', [python, ...args], {
    cwd: dir, env: { ...injected, PATH: process.env.PATH },
  });
  pythonSends = [];
  const messageId = (await runDigest('send', '2026-12-10', digest)).stdout.trim();
  assert.equal(pythonSends.length, 2);
  assert.deepEqual(pythonSends[0], pythonSends[1]);
  assert.equal(pythonSends[0].messageId, messageId);
  const beforeDelivery = sent.length;
  await deliver();
  assert.equal(sent.length, beforeDelivery + 1);
  assert.equal(sent.at(-1)?.to, email);
  assert.deepEqual(JSON.parse((await runDigest('receipt', messageId)).stdout), {
    message_id: messageId, status: 'simulated', provider_confirmation: false,
  });
  await cli(['disconnect', ...saved]);
  await assert.rejects(cli(send, report), /401.*connect again with a new private file/);
});
