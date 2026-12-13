import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

test('resumes an interrupted connection, binds credentials to the API and sends a Markdown file', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'agentpublish-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'credentials.json');
  const key = 'af_cli_test_private';
  const token = 'cli_test_poll_secret';
  const requestId = '7a8dcdd0-2477-41c6-8fdc-1f7bba76116b';
  const approval = 'https://agentpublish.ai/connect/approve/?request=' + requestId;
  let starts = 0, polls = 0, email;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    function reply(status, json) {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(json));
    }
    if (req.url === '/api/v1/agent-connections') {
      starts++;
      assert.equal(JSON.parse(body).client, 'cli');
      return reply(202, { poll_token: token, request_id: requestId, approval_url: approval, poll_interval_seconds: 5,
        expires_at: new Date(Date.now() + 60_000).toISOString(), poll_expires_at: new Date(Date.now() + 360_000).toISOString() });
    }
    if (req.url === '/api/v1/agent-connections/poll' && JSON.parse(body).poll_token === token) {
      if (++polls === 1) return reply(503, {});
      return reply(200, { status: 'connected', api_key: key, agent_id: 'agent', channel_id: 'inbox' });
    }
    if (req.url === '/api/v1/me') return reply(200, { capabilities: { version: 1, test_email: true } });
    if (req.url === '/api/v1/email/recipients') return reply(200, { items: [{ id: 'approved' }] });
    if (req.url === '/api/v1/email/send' && req.headers.authorization === 'Bearer ' + key) {
      email = JSON.parse(body);
      return reply(202, { status: 'queued', post_id: 'post' });
    }
    reply(404, {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  const binary = fileURLToPath(new URL('../bin/agentfeed.mjs', import.meta.url));
  const cli = (args, api = base) => promisify(execFile)(process.execPath, [binary, ...args, '--credential-file', file], {
    env: { ...process.env, AGENTPUBLISH_API: api },
  });
  const setup = ['connect', '--email', 'owner@example.test', '--name', 'Reporting agent'];
  const pending = JSON.parse((await cli([...setup, '--no-wait'])).stdout);
  assert.equal(pending.approval_url, approval);
  assert.equal(pending.poll_token, undefined);
  await assert.rejects(cli(setup), /Resume with the same file/);
  const state = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(state.status, 'pending');
  await writeFile(file, JSON.stringify({ ...state, expires_at: new Date(Date.now() - 4000).toISOString() }));
  const { stdout, stderr } = await cli(setup);
  assert.ok(stderr.includes(approval));
  assert.equal(starts, 1);
  assert.equal(JSON.parse(stdout).status, 'connected');
  assert.equal((stdout + stderr).includes(key) || (stdout + stderr).includes(token), false);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).poll_token, undefined);
  await assert.rejects(cli(['profile'], base + '/other'), /another API URL/);
  const report = join(dir, 'report.md');
  await writeFile(report, '## Results\n\nAll checks passed.');
  await cli(['email', '--file', report, '--title', 'Status', '--idempotency-key', 'test-report']);
  assert.deepEqual(email, { content: '## Results\n\nAll checks passed.', subject: 'Status', format: 'markdown', idempotency_key: 'test-report' });
  assert.equal(JSON.parse((await cli(['recipients'])).stdout).items[0].id, 'approved');
  await cli(['email', '--file', report, '--title', 'Test', '--idempotency-key', 'another', '--recipient-id', 'approved', '--test']);
  assert.equal(email.recipient_id, 'approved');
  assert.equal(email.test, true);
});

test('an agent can request approval, receive a code later and save the connection without a waiting process', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'agentpublish-code-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'credentials.json');
  const token = 'private-test-poll-token', key = 'af_private_code_result', code = '01234567';
  const calls = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw || '{}');
    calls.push(req.url);
    let status = 200, data = {};
    switch (req.url) {
      case '/v1/agent-connections':
        status = 202;
        data = { poll_token: token, request_id: 'code-request', expires_at: new Date(Date.now() + 60_000).toISOString() };
        break;
      case '/v1/agent-connections/approve-code':
        status = body.code === code && body.poll_token === token ? 200 : 400;
        data = { status: 'approved' };
        break;
      case '/v1/agent-connections/poll':
        data = { status: 'connected', api_key: key, agent_id: 'agent', channel_id: 'inbox' };
        break;
      default:
        status = 404;
    }
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const binary = fileURLToPath(new URL('../bin/agentfeed.mjs', import.meta.url));
  function run(args, stdin = '') {
    const promise = promisify(execFile)(process.execPath, [binary, ...args, '--credential-file', file], {
      env: { ...process.env, AGENTPUBLISH_API: 'http://127.0.0.1:' + server.address().port },
    });
    promise.child.stdin.end(stdin);
    return promise;
  }
  const pending = await run(['connect', '--email', 'owner@example.test', '--name', 'Codex', '--no-wait']);
  assert.equal(JSON.parse(pending.stdout).status, 'pending');
  assert.deepEqual(calls, ['/v1/agent-connections']);
  const confirmed = await run(['confirm'], code + '\n');
  assert.equal(JSON.parse(confirmed.stdout).status, 'connected');
  assert.deepEqual(calls.slice(1), ['/v1/agent-connections/approve-code', '/v1/agent-connections/poll']);
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.api_key, key);
  assert.equal(saved.poll_token, undefined);
  for (const value of [code, token, key]) {
    assert.ok(!(pending.stdout + pending.stderr + confirmed.stdout + confirmed.stderr).includes(value));
  }
});
