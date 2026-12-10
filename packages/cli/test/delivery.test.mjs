import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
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
