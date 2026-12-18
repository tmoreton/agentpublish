import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { waitForReceipt } from '../bin/receipt.mjs';

test('waiting for delivery polls the same message without sending a second email', async (t) => {
  const requests = [];
  let reads = 0;
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    requests.push([req.method, req.url, raw]);
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'POST') {
      res.writeHead(202).end(JSON.stringify({ post_id: 'sample', status: 'queued', url: '/post/?id=sample' }));
    } else if (req.url.includes('?cursor=')) {
      res.end(JSON.stringify({ message_id: 'sample', status: 'processing', counts_scope: 'page' }));
    } else {
      const status = ++reads === 1 ? 'submitted' : 'delivered';
      res.end(JSON.stringify({ message_id: 'sample', status, provider_confirmation: status === 'delivered' }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const bin = fileURLToPath(new URL('../bin/agentfeed.mjs', import.meta.url));
  function cli(args, content = '') {
    const run = promisify(execFile)(process.execPath, [bin, ...args], {
      env: { ...process.env, AGENTPUBLISH_API: 'http://127.0.0.1:' + server.address().port, AGENTPUBLISH_API_KEY: 'test-key' },
    });
    run.child.stdin.end(content);
    return run;
  }
  const result = await cli(['email', '--title', 'Hello', '--file', '-', '--idempotency-key', 'test-email', '--wait'], '# Hello');
  assert.match(result.stderr, /Checking delivery for sample/);
  assert.deepEqual(JSON.parse(result.stdout), {
    post_id: 'sample', url: '/post/?id=sample', message_id: 'sample', status: 'delivered', provider_confirmation: true,
  });
  const page = await cli(['delivery', 'sample', '--wait', '--cursor', 'a+b']);
  assert.equal(JSON.parse(page.stdout).counts_scope, 'page');
  assert.deepEqual(requests.map(([method, url]) => method + ' ' + url), [
    'POST /v1/email/send', 'GET /v1/posts/sample/delivery-status', 'GET /v1/posts/sample/delivery-status',
    'GET /v1/posts/sample/delivery-status?cursor=a%2Bb',
  ]);
});

test('a timeout preserves the latest pending receipt and terminal outcomes return immediately', async () => {
  const pending = { message_id: 'sample', status: 'submitted', provider_confirmation: false };
  const timedOut = await waitForReceipt('sample', async () => pending, AbortSignal.timeout(30));
  assert.deepEqual(timedOut, { ...pending, wait_timed_out: true });
  for (const status of ['simulated', 'bounced', 'expired']) {
    const receipt = { ...pending, status };
    assert.deepEqual(await waitForReceipt('sample', async () => receipt), receipt);
  }
  await assert.rejects(waitForReceipt('another', async () => pending), /different message/);
});

test('CLI sends an owner checklist and reads its saved decisions using the same IDs', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'ap-checklist-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'tasks.json');
  const checklist = { items: [{ id: 'doc_4', label: 'Review copy' }], timezone: 'Asia/Tokyo' };
  await writeFile(file, JSON.stringify(checklist));
  const sent = [];
  let enabled = false;
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/me') return res.end(JSON.stringify({ capabilities: { version: 1, checklists: enabled, email_design: enabled } }));
    sent.push([req.url, JSON.parse(raw)]);
    if (req.url === '/v1/email/send') return res.writeHead(202).end(JSON.stringify({ message_id: 'release' }));
    res.end(JSON.stringify({ items: [{ id: 'doc_4', state: 'done' }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const cli = (...args) => promisify(execFile)(process.execPath,
    [fileURLToPath(new URL('../bin/agentfeed.mjs', import.meta.url)), ...args], {
      env: { ...process.env, AGENTPUBLISH_API: 'http://127.0.0.1:' + server.address().port, AGENTPUBLISH_API_KEY: 'test-key' },
    });
  const report = join(folder, 'report.md');
  await writeFile(report, 'Review these edits.');
  const args = ['email', '--title', 'Review', '--file', report, '--checklist', file, '--idempotency-key', 'r4'];
  await assert.rejects(cli(...args), /does not support personal checklists/);
  enabled = true;
  await assert.rejects(cli(...args, '--recipient-id', 'foreign'), /verified owner/);
  await assert.rejects(cli(...args, '--channel', 'team'), /verified owner/);
  await assert.rejects(cli('checklist-status'), /task IDs/);
  const design = { logo_url: 'https://example.test/logo.png', accent: '#552244' };
  const style = join(folder, 'style.json');
  await writeFile(style, JSON.stringify(design));
  await assert.rejects(cli(...args, '--design', style, '--channel', 'team'), /verified owner/);
  await cli(...args, '--design', style);
  const result = await cli('checklist-status', 'doc_4', 'doc_5');
  assert.equal(JSON.parse(result.stdout).items[0].state, 'done');
  assert.deepEqual(sent, [
    ['/v1/email/send', { subject: 'Review', content: 'Review these edits.', format: 'markdown', idempotency_key: 'r4', checklist, design }],
    ['/v1/email/checklist/status', { ids: ['doc_4', 'doc_5'] }],
  ]);
});
