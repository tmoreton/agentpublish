import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const cli = fileURLToPath(new URL('../bin/agentfeed.mjs', import.meta.url));
const watcher = fileURLToPath(new URL('../../../integrations/python/watch_replies.py', import.meta.url));
const thread = '8a580813-56bb-435a-a943-e7cdb50221b8';
const reply = 'ab646ea7-f94e-4a41-859c-bffb50193cc0';
const replyPath = '/api/v1/email/threads/' + thread;
const ackPath = replyPath + '/replies/' + reply + '/acknowledge';
const item = { thread_id: thread, id: reply, role: 'user', content: 'private text; $(echo do-not-interpret)' };
const queued = { thread_id: thread, message_id: 'outgoing', status: 'queued' };

async function setup(t, respond) {
  const folder = await mkdtemp(join(tmpdir(), 'agentpublish-inbox-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const data of req) raw += data;
    const body = raw ? JSON.parse(raw) : undefined;
    requests.push([req.method, req.url, body]);
    assert.equal(req.headers.authorization, 'Bearer private-key');
    const [status, result] = respond(req.url, body);
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const env = { ...process.env, AGENTPUBLISH_API: base, AGENTPUBLISH_API_KEY: 'private-key', OTHER_SECRET: 'private' };
  const file = join(folder, 'connection.json');
  await writeFile(file, JSON.stringify({ status: 'connected', api_key: 'private-key', api: base }), { mode: 0o600 });
  return {
    folder, requests,
    run(args, stdin = '') {
      const job = promisify(execFile)(process.execPath, [cli, ...args], { env });
      job.child.stdin.end(stdin);
      return job;
    },
    watch(program, send = false, conversationId) {
      return promisify(execFile)('python3', [watcher, '--once', '--credential-file', file,
        ...(conversationId ? ['--conversation-id', conversationId] : []),
        ...(send ? ['--send-answer'] : []), '--', process.execPath, '-e', program], { env, cwd: folder });
    },
  };
}

test('private CLI commands use paginated email routes, queue one answer and acknowledge separately', async t => {
  const { run, requests } = await setup(t, path => {
    if (path === replyPath + '/reply') return [202, queued];
    if (path === '/api/v1/posts/outgoing/delivery-status') return [200, { message_id: 'outgoing', status: 'delivered' }];
    if (path === ackPath) return [200, { id: reply, acknowledged_at: '2026-12-11T13:00:00.000Z' }];
    return [200, { items: [item] }];
  });
  const inbox = await run(['inbox', '--cursor', 'one+two']);
  assert.deepEqual(JSON.parse(inbox.stdout).items, [item]);
  await run(['thread', thread, '--cursor', 'three/four']);
  const sent = await run(['reply', thread, reply, '--file', '-', '--idempotency-key', 'key', '--wait'], '**Yes**');
  assert.equal(JSON.parse(sent.stdout).status, 'delivered');
  await run(['acknowledge-email', thread, reply]);
  assert.deepEqual(requests, [
    ['GET', '/api/v1/email/inbox?cursor=one%2Btwo', undefined],
    ['GET', replyPath + '?cursor=three%2Ffour', undefined],
    ['POST', replyPath + '/reply', { reply_id: reply, content: '**Yes**', format: 'markdown', idempotency_key: 'key' }],
    ['GET', '/api/v1/posts/outgoing/delivery-status', undefined],
    ['POST', ackPath, {}],
  ]);
  await assert.rejects(run(['reply', thread, reply, '--file', '-']), /idempotency-key/);
  await assert.rejects(run(['reply', thread, reply, '--channel', 'other']), /original recipient/);
  assert.equal(requests.length, 5);
});

test('listener polls all pages, passes JSON on stdin without secrets and sends nothing by default', async t => {
  const { watch, folder, requests } = await setup(t, path => {
    if (path === '/api/v1/email/inbox') return [200, { items: [], next_cursor: 'next+page' }];
    if (path === '/api/v1/email/inbox?cursor=next%2Bpage') return [200, { items: [item] }];
    if (path === ackPath) return [200, { id: reply }];
    return [404, {}];
  });
  const result = await watch(`
    const fs = require('node:fs');
    if (process.env.AGENTPUBLISH_API_KEY || process.env.OTHER_SECRET || process.argv.length !== 1) process.exit(1);
    const input = fs.readFileSync(0, 'utf8');
    fs.writeFileSync('event.json', input);
    console.error(input);
    console.log(JSON.stringify({answer:'Do not send'}));
  `);
  assert.deepEqual(JSON.parse(await readFile(join(folder, 'event.json'), 'utf8')), item);
  assert.equal(result.stdout + result.stderr, '');
  assert.deepEqual(requests.map(r => r[1]), ['/api/v1/email/inbox', '/api/v1/email/inbox?cursor=next%2Bpage', ackPath]);
});

test('listener leaves failed work pending and recovers a queued answer after a lost response', async t => {
  let answered = false;
  const { watch, requests } = await setup(t, path => {
    if (path === '/api/v1/email/inbox') return [200, { items: [item] }];
    if (path === replyPath) return [200, { items: [{ role: 'agent', content: 'Original report' }], next_cursor: 'last' }];
    if (path === replyPath + '?cursor=last')
      return [200, { items: answered ? [item, { role: 'agent', reply_id: reply }] : [item] }];
    if (path === replyPath + '/reply') {
      answered = true;
      return [503, {}];
    }
    if (path === ackPath) return [200, { id: reply }];
    return [404, {}];
  });
  const fail = 'console.error("private text"); process.exit(1)';
  await assert.rejects(watch(fail), error => error.code === 1 && !error.stderr.includes('private text'));
  await assert.rejects(watch('console.log("bad result")', true));
  await assert.rejects(watch(`
    const message = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    if (message.history.length !== 2) process.exit(1);
    console.log(JSON.stringify({answer: "Yes"}));
  `, true));
  assert.deepEqual(requests.filter(r => r[0] === 'POST'), [['POST', replyPath + '/reply', {
    reply_id: reply, content: 'Yes', format: 'markdown', idempotency_key: 'watch-reply-' + reply,
  }]]);
  await watch(fail, true);
  assert.deepEqual(requests.filter(r => r[0] === 'POST').map(r => r[1]), [replyPath + '/reply', ackPath]);
});

test('listener acknowledges only after a confirmed opt-in send', async t => {
  const { watch, requests } = await setup(t, path => {
    if (path === replyPath + '/reply') return [202, queued];
    if (path === ackPath) return [200, { id: reply }];
    return [200, { items: [item] }];
  });
  await watch('console.log(JSON.stringify({answer:"OK"}))', true);
  assert.deepEqual(requests.map(r => r[1]), ['/api/v1/email/inbox', replyPath, replyPath + '/reply', ackPath]);
});

const conversationPath = '/api/v1/conversations/' + thread;
const message = {
  id: reply, contact_id: '4f8ff697-3601-4cad-a7d8-e4f45d1549dd', conversation_id: thread,
  author: 'human', content: 'private text; $(echo do-not-interpret)', subject: 'Project timeline',
};
const other = { ...message, conversation_id: '7289ddb9-995c-48ef-8b5d-98fb6ece0334', content: 'unrelated' };
const original = { ...message, author: 'agent', id: '9292ef5b-200a-4a3c-9e03-ab931af1bb43', content: 'Friday' };

test('contact listener only passes human messages from the selected conversation and acknowledges without sending by default', async t => {
  const { watch, folder, requests } = await setup(t, path => {
    if (path === '/api/v1/messages') return [200, { items: [other, original], next_cursor: 'more+items' }];
    if (path === '/api/v1/messages?cursor=more%2Bitems') return [200, { items: [message] }];
    if (path === '/api/v1/messages/' + reply + '/acknowledge') return [200, { id: reply }];
    return [404, {}];
  });
  const result = await watch(`
    const fs = require('node:fs');
    if (process.env.AGENTPUBLISH_API_KEY || process.env.OTHER_SECRET) process.exit(1);
    const input = fs.readFileSync(0, 'utf8');
    fs.writeFileSync('event.json', input, { flag: 'wx' });
    console.error(input);
    console.log(JSON.stringify({ answer: 'Do not send' }));
  `, false, thread);
  assert.equal(result.stdout + result.stderr, '');
  assert.deepEqual(JSON.parse(await readFile(join(folder, 'event.json'), 'utf8')), message);
  assert.deepEqual(requests, [
    ['GET', '/api/v1/messages', undefined],
    ['GET', '/api/v1/messages?cursor=more%2Bitems', undefined],
    ['POST', '/api/v1/messages/' + reply + '/acknowledge', {}],
  ]);
});

test('contact answers include only the selected history, preserve review and acknowledge in the same request', async t => {
  let status = 'pending_approval';
  const { watch, requests } = await setup(t, path => {
    if (path === '/api/v1/messages') return [200, { items: [other, original, message] }];
    if (path === conversationPath) return [200, { items: [original], next_cursor: 'last' }];
    if (path === conversationPath + '?cursor=last') return [200, { items: [message] }];
    if (path === conversationPath + '/messages') return [201, { id: 'answer', conversation_id: thread, status }];
    return [404, {}];
  });
  for (status of ['pending_approval', 'sent']) {
    const result = await watch(`
      const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
      if (input.history.length !== 2 || input.history[1].id !== input.id) process.exit(1);
      console.error(input);
      console.log(JSON.stringify({ answer: input.history[0].content }));
    `, true, thread);
    assert.equal(result.stdout + result.stderr, '');
    assert.deepEqual(requests.splice(0), [
      ['GET', '/api/v1/messages', undefined],
      ['GET', conversationPath, undefined],
      ['GET', conversationPath + '?cursor=last', undefined],
      ['POST', conversationPath + '/messages', {
        content: 'Friday', in_reply_to: reply, idempotency_key: 'watch-message-' + reply,
      }],
    ]);
  }
});

test('contact listener rejects mixed history before invoking the handler and leaves failed answers pending', async t => {
  let mixed = true;
  const { watch, folder, requests } = await setup(t, path => {
    if (path === '/api/v1/messages') return [200, { items: [message] }];
    if (path === conversationPath) return [200, { items: mixed ? [message, other] : [message] }];
    return [503, { error: { message: 'private text' } }];
  });
  const program = "require('node:fs').writeFileSync('called', 'yes'); console.log(JSON.stringify({answer:'private text'}));";
  const failed = error => error.code === 1 && !/private text|private-key/.test(error.stdout + error.stderr);
  await assert.rejects(watch(program, true, thread), failed);
  await assert.rejects(readFile(join(folder, 'called')), { code: 'ENOENT' });
  mixed = false;
  await assert.rejects(watch(program, true, thread), failed);
  await assert.rejects(watch(program, true, thread), failed);
  const posts = requests.filter(([method]) => method === 'POST');
  assert.equal(posts.length, 2);
  assert.equal(posts[0][1], conversationPath + '/messages');
  assert.deepEqual(posts[0], posts[1]);
});
