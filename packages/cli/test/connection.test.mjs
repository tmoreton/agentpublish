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
      return reply(202, { poll_token: token, request_id: 'test-request', poll_interval_seconds: 5, expires_at: new Date(Date.now() + 60_000).toISOString() });
    }
    if (req.url === '/api/v1/agent-connections/poll' && JSON.parse(body).poll_token === token) {
      if (++polls === 1) return reply(503, {});
      return reply(200, { status: 'connected', api_key: key, agent_id: 'agent', channel_id: 'inbox' });
    }
    if (req.url === '/api/v1/email/send' && req.headers.authorization === 'Bearer ' + key) {
      email = JSON.parse(body);
      return reply(202, { status: 'queued', post_id: 'post' });
    }
    if (req.url === '/api/v1/posts/post/delivery-status' && req.headers.authorization === 'Bearer ' + key)
      return reply(200, { message_id: 'post', status: 'simulated', provider_confirmation: false });
    reply(404, {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  const binary = fileURLToPath(new URL('../bin/agentfeed.mjs', import.meta.url));
  const cli = (args, api) => promisify(execFile)(process.execPath, [binary, ...args, '--credential-file', file], {
    env: api ? { AGENTPUBLISH_API: api } : {},
    timeout: 10_000,
  });
  const setup = ['connect', '--email', 'owner@example.test', '--name', 'Reporting agent'];
  await assert.rejects(cli(setup, base), /Resume with the same file/);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).status, 'pending');
  const { stdout, stderr } = await cli(setup);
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
  await cli(['email', '--file', report, '--title', 'Test send', '--idempotency-key', 'explicit-test', '--test']);
  assert.deepEqual(email, { content: '## Results\n\nAll checks passed.', subject: 'Test send', format: 'markdown', idempotency_key: 'explicit-test', test: true });
  const verify = ['email', '--test', '--idempotency-key', 'verification-1', '--wait'];
  // execFile keeps stdin open. A built-in sample must finish without reading it.
  const receipt = JSON.parse((await cli(verify)).stdout);
  assert.equal(receipt.status, 'simulated');
  assert.equal(receipt.message_id, 'post');
  const sample = email;
  assert.match(sample.subject, /test/i);
  assert.match(sample.content, /test email/i);
  assert.equal(sample.idempotency_key, 'verification-1');
  assert.equal(sample.test, true);
  await cli(verify);
  assert.deepEqual(email, sample);
  await assert.rejects(cli(['email', '--test']), /Missing --idempotency-key/);
  await assert.rejects(cli(['email', '--idempotency-key', 'daily', '--file', report]), /Missing --title/);
  await assert.rejects(cli(['email', '--idempotency-key', 'daily', '--title', 'Daily report']), /Missing --file/);
  await promisify(execFile)(process.execPath, [binary, 'email', '--file', report, '--title', 'Legacy runner', '--idempotency-key', 'legacy'], {
    env: { AGENTFEED_API: base, AGENTFEED_API_KEY: key },
  });
  assert.equal(email.subject, 'Legacy runner');
  const saved = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...saved, api: 'http://insecure.example.test' }));
  await assert.rejects(cli(['profile']), /Use HTTPS/);
  await writeFile(file, key);
  await assert.rejects(cli(['profile']), error => {
    assert.match(error.stderr, /Invalid connection file/);
    assert.ok(!error.stderr.includes(key));
    return true;
  });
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
      env: args[0] === 'connect' ? { AGENTPUBLISH_API: 'http://127.0.0.1:' + server.address().port } : {},
    });
    promise.child.stdin.end(stdin);
    return promise;
  }
  const pending = await run(['connect', '--email', 'owner@example.test', '--name', 'Codex', '--no-wait']);
  const details = JSON.parse(pending.stdout);
  assert.equal(details.status, 'pending');
  assert.equal(details.agent_name, 'Codex');
  assert.equal(details.destination, 'owner@example.test');
  assert.match(details.next_step, /approval email/);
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

test('malformed saved or injected credentials are rejected without printing any part of the key', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'agentpublish-malformed-key-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'connection.json');
  const malformed = 'fixture-private-prefix\nfixture-private-suffix';
  const base = 'http://127.0.0.1:1/api/';
  const binary = fileURLToPath(new URL('../bin/agentfeed.mjs', import.meta.url));
  const run = (args, env) => promisify(execFile)(process.execPath, [binary, ...args], { env });
  await writeFile(file, JSON.stringify({ status: 'connected', api: base, api_key: malformed }), { mode: 0o600 });
  const redacted = error => {
    assert.match(error.stderr, /^Invalid credential format\./);
    assert.doesNotMatch(error.stdout + error.stderr, /fixture-private/);
    return true;
  };
  await assert.rejects(run(['confirm', '--credential-file', file], {}), redacted);
  await assert.rejects(run(['delivery', 'message'], { AGENTPUBLISH_API: base, AGENTPUBLISH_API_KEY: malformed }), redacted);
  await assert.rejects(run(['profile'], { AGENTFEED_API: base, AGENTFEED_API_KEY: malformed }), redacted);
});
