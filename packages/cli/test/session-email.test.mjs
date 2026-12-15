import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const cli = fileURLToPath(new URL('../bin/agentfeed.mjs', import.meta.url));
const email = 'person@gmail.com';
const connect = ['connect', '--email', email, '--name', 'mini'];
const subject = 'Which check should I rerun?';

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'agentpublish-session-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const project = join(home, 'project');
  await mkdir(project);
  function session(env, cwd = project) {
    return async (args, input) => {
      const command = promisify(execFile)(process.execPath, [cli, 'session-email', ...args], {
        cwd, env: { HOME: home, ...env }, timeout: 10_000,
      });
      command.child.stdin.end(JSON.stringify(input));
      return JSON.parse((await command).stdout);
    };
  }
  const codex = { CODEX_THREAD_ID: randomUUID() };
  return {
    run: session(codex), otherSession: session({ CODEX_THREAD_ID: randomUUID() }),
    otherProject: session(codex, home), session, codex,
  };
}

function message(to, from = email) {
  return {
    id: '19bc120000000001', thread_id: '19bc120000000001', internal_date: String(Date.now()), label_ids: ['SENT'],
    payload: {
      mime_type: 'text/plain',
      headers: [{ name: 'From', value: from }, { name: 'To', value: to }, { name: 'Subject', value: subject }],
      body: { content: 'Check the build log.' },
    },
  };
}

test('a Gmail address is stable for one session and project until disconnected', async t => {
  const { run, otherSession, otherProject } = await fixture(t);
  await assert.rejects(run(['status']));
  const connected = await run(connect);
  assert.equal(connected.status, 'connected');
  assert.equal(connected.owner, email);
  assert.match(connected.address, /^person\+mini-[a-z0-9]+@gmail\.com$/i);
  assert.ok(connected.query.includes('to:' + connected.address));
  assert.match(connected.query, /\bin:sent\b/);
  assert.equal((await run(connect)).address, connected.address);
  await assert.rejects(run(['connect', '--email', 'another@gmail.com', '--name', 'mini']));
  assert.equal((await run(['status'])).address, connected.address);
  await assert.rejects(otherSession(['status']));
  await assert.rejects(otherProject(['status']));
  const other = await otherSession(connect);
  assert.notEqual(other.address, connected.address);
  await run(['disconnect']);
  await assert.rejects(run(['status']));
  assert.equal((await otherSession(['status'])).address, other.address);
  assert.notEqual((await run(connect)).address, connected.address);
});

test('only this session’s AgentPublish alias can be enabled, alongside its Gmail address', async t => {
  const { run, otherSession } = await fixture(t);
  const { address, alias_candidate: alias } = await run(connect);
  const other = await otherSession(connect);
  assert.equal(alias, address.split('+')[1].replace('@gmail.com', '@agentpublish.ai'));
  assert.equal((await run(['status'])).alias_candidate, alias);
  await assert.rejects(run(['enable-alias', other.alias_candidate]));
  await assert.rejects(run(['enable-alias', alias.replace('@agentpublish.ai', '@example.test')]));
  assert.equal((await run(['status'])).address, address);
  await run(['enable-alias', alias]);
  await run(['enable-alias', alias]);
  const active = await run(['status']);
  assert.equal(active.address, alias);
  assert.equal(active.gmail_address, address);
  assert.ok(active.query.includes('{to:' + alias + ' to:' + address + '}') ||
    active.query.includes('{to:' + address + ' to:' + alias + '}'));
  assert.match(active.query, /\bin:sent\b/);
  assert.equal((await run(connect)).address, alias);
  assert.equal((await otherSession(['status'])).address, other.address);
  const messages = [message(other.alias_candidate), message(alias, 'stranger@example.test'),
    { ...message(alias), label_ids: ['INBOX'] }].map((item, index) => ({ ...item, id: '19bc12000000001' + index }));
  assert.equal((await run(['next'], { email, messages })).status, 'idle');
  assert.equal((await otherSession(['next'], { email, messages: [message(alias)] })).status, 'idle');
});

test('alias changes preserve handled messages and cannot redirect a pending answer', async t => {
  const { run } = await fixture(t);
  const { address, alias_candidate: alias } = await run(connect);
  const next = (...messages) => run(['next'], { email, messages });
  const original = message(address);
  const beforeActivation = { ...message(alias), id: '19bc120000000009', internal_date: String(Date.now() - 2000) };
  const sent = (item, id) => run(['sent', item.id], { email, id, thread_id: item.thread_id, label_ids: ['SENT'] });
  assert.equal((await next(original)).reply.reply_to, address);
  await assert.rejects(run(['enable-alias', alias]));
  await sent(original, '19bc120000000002');
  await run(['enable-alias', alias]);
  assert.equal((await next(original, beforeActivation)).status, 'idle');
  const direct = { ...message(alias), id: '19bc120000000003', internal_date: String(Math.floor(Date.now() / 1000) * 1000) };
  await run(['enable-alias', alias]);
  assert.equal((await next(direct)).reply.reply_to, alias);
  await assert.rejects(run(['disable-alias']));
  await sent(direct, '19bc120000000004');
  const fallback = { ...message(address), id: '19bc120000000005' };
  assert.equal((await next(fallback)).reply.reply_to, alias);
  await sent(fallback, '19bc120000000006');
  await run(['disable-alias']);
  await run(['disable-alias']);
  const restored = await run(['status']);
  assert.equal(restored.address, address);
  assert.ok(!restored.query.includes(alias));
  assert.equal((await next(original, fallback, { ...direct, id: '19bc120000000007' })).status, 'idle');
  assert.equal((await next({ ...fallback, id: '19bc120000000008' })).reply.reply_to, address);
});

test('a long Gmail name and session name still leave room for a unique address', async t => {
  const { run } = await fixture(t);
  const { gmail_address, alias_candidate } = await run([
    'connect', '--email', 'a'.repeat(32) + '@gmail.com', '--name', 'b'.repeat(16),
  ]);
  assert.equal(gmail_address.split('@')[0].length, 64);
  assert.match(alias_candidate, /^b{16}-[a-f0-9]{14}@agentpublish\.ai$/);
  assert.equal((await run(['enable-alias', alias_candidate])).address, alias_candidate);
});

test('requires one valid host session and separates Codex and Claude Code even for the same ID', async t => {
  const { run, session, codex } = await fixture(t);
  const claude = { CLAUDE_SESSION_ID: codex.CODEX_THREAD_ID };
  await assert.rejects(session({})(connect));
  await assert.rejects(session({ CODEX_THREAD_ID: 'last' })(connect));
  await assert.rejects(session({ ...codex, ...claude })(connect));
  const { address } = await run(connect);
  await assert.rejects(session(claude)(['status']));
  assert.notEqual((await session(claude)(connect)).address, address);
});

test('only the connected account’s own sent mail to the specific session can become a request', async t => {
  const { run, otherSession } = await fixture(t);
  const { address } = await run(connect);
  const other = await otherSession(connect);
  const incoming = message(address);
  await assert.rejects(run(['next'], { email: 'elsewhere@gmail.com', messages: [incoming] }));
  const messages = [
    message(address, 'stranger@example.test'),
    { ...incoming, label_ids: ['INBOX'] },
    message(other.address),
    message(email),
  ].map((item, index) => ({ ...item, id: '19bc12000000001' + index }));
  const ignored = await run(['next'], { email, messages });
  assert.equal(ignored.status, 'idle');
  assert.equal(ignored.text, undefined);
  assert.equal((await run(['next'], { email, messages: [incoming] })).status, 'ready');
});

test('only the reserved message can be released for retry after a failed send', async t => {
  const { run } = await fixture(t);
  const { address } = await run(connect);
  const earlier = message(address);
  const later = { ...message(address), id: '19bc120000000005', internal_date: String(Date.now() + 1000) };
  const poll = () => run(['next'], { email, messages: [later, earlier] });
  assert.equal((await poll()).reply.reply_message_id, earlier.id);
  assert.deepEqual((await run(['status'])).pending, { id: earlier.id, thread_id: earlier.thread_id });
  await assert.rejects(run(['release', later.id]));
  assert.equal((await poll()).status, 'pending');
  await run(['release', earlier.id]);
  assert.equal((await poll()).reply.reply_message_id, earlier.id);
});

test('concurrent polls reserve once and only a matching Gmail receipt completes that message', async t => {
  const { run } = await fixture(t);
  const { address } = await run(connect);
  const original = message(address);
  const poll = () => run(['next'], { email, messages: [original] });
  const results = await Promise.all([poll(), poll()]);
  assert.deepEqual(results.map(result => result.status).sort(), ['pending', 'ready']);
  const ready = results.find(result => result.status === 'ready');
  assert.equal(ready.text, original.payload.body.content);
  assert.equal(ready.thread_id, original.thread_id);
  assert.deepEqual(ready.reply, {
    to: email, reply_to: address, reply_message_id: original.id, subject,
  });
  const sent = ['sent', original.id];
  const receipt = { email, id: '19bc120000000002', thread_id: original.thread_id, label_ids: ['SENT'] };
  await assert.rejects(run(['sent', receipt.id], receipt));
  await assert.rejects(run(sent, { ...receipt, id: original.id }));
  await assert.rejects(run(sent, { ...receipt, thread_id: '19bc120000000003' }));
  await assert.rejects(run(sent, { ...receipt, email: 'elsewhere@gmail.com' }));
  await assert.rejects(run(sent, { ...receipt, label_ids: ['DRAFT'] }));
  await assert.rejects(run(sent, { ...receipt, label_ids: ['SENT', 'DRAFT'] }));
  assert.equal((await poll()).status, 'pending');
  assert.equal((await run(sent, receipt)).status, 'sent');
  assert.equal((await run(sent, receipt)).status, 'sent');
  await assert.rejects(run(sent, { ...receipt, id: '19bc120000000003' }));
  assert.equal((await poll()).status, 'idle');

  const followup = { ...message(address), id: '19bc120000000004' };
  const search = { email, message_ids: [followup.id, receipt.id, original.id, followup.id] };
  assert.deepEqual(await run(['unseen'], search), { message_ids: [followup.id] });
  await assert.rejects(run(['unseen'], { ...search, email: 'another@gmail.com' }));
  await assert.rejects(run(['unseen'], { email, message_ids: ['bad id'] }));
  const next = await run(['next'], { email, messages: [original, followup] });
  assert.equal(next.status, 'ready');
  assert.equal((await run(['unseen'], search)).status, 'pending');
  assert.equal(next.reply.reply_message_id, followup.id);
  assert.equal(next.thread_id, original.thread_id);
  const confirm = ['sent', followup.id];
  await assert.rejects(run(confirm, { ...receipt, id: original.id }));
  await assert.rejects(run(confirm, receipt));
  assert.equal((await run(confirm, { ...receipt, id: '19bc120000000005' })).status, 'sent');
  assert.deepEqual(await run(['unseen'], search), { message_ids: [] });
  assert.equal((await run(['next'], { email, messages: [followup, original] })).status, 'idle');
});
