import { strict as assert } from 'node:assert';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { Delivery, type Job } from '../src/delivery.js';
import { mailRouting } from '../src/delivery-lambda.js';
import type { Mail } from '../src/delivery-format.js';
import { receiveReply } from '../src/email-threads.js';
import { parseReply } from '../src/reply-lambda.js';
import { directMcpResource } from '../src/mcp-endpoints.js';
import { update, uid } from '../src/model.js';
import { LocalStore } from '../src/store.js';

const email = 'owner@example.test';
const inbox = '/v1/email/inbox';
const threadPath = (id: string) => '/v1/email/threads/' + id;
async function fixture(t: TestContext) {
  process.env.PUBLIC_AGENT_ONBOARDING = 'true';
  process.env.SES_CONFIG_SET = 'outbound';
  process.env.SES_REPLIES_CONFIG_SET = 'replies';
  const store = new LocalStore(), app = createApp(store);
  t.after(() => store.close());
  const jobs: Job[] = [], messages: { to: string; mail: Mail; messageId: string }[] = [];
  const worker = new Delivery(store, {
    now: Date.now, enqueue: async batch => { jobs.push(...batch); }, push: async () => assert.fail(),
    mail: async (to, mail) => {
      const messageId = uid();
      messages.push({ to, mail, messageId });
      return { status: 'submitted', messageId };
    },
  });
  async function deliver(id: string) {
    await worker.run({ kind: 'outbox', id });
    while (jobs.length) await worker.run(jobs.shift()!);
    return messages.at(-1)!;
  }
  const request = (key: string) => async (url: string, data?: unknown, status = 200) => {
    const response = await app.request(url, {
      method: data ? 'POST' : 'GET', body: data ? JSON.stringify(data) : undefined,
      headers: { 'Content-Type': 'application/json', ...(key && { Authorization: 'Bearer ' + key }) },
    });
    const json = await response.json();
    assert.equal(response.status, status, url + ' ' + (json.error?.code ?? ''));
    return json;
  };
  async function connect(allow_replies = true) {
    const call = request(''), path = '/v1/agent-connections';
    const start = await call(path, { email, agent_name: 'Weekly report' }, 202);
    const { mail } = await deliver('connection:' + start.request_id);
    assert.equal(mailRouting(mail).configuration, 'outbound');
    const verification_token = mail.text.match(/(?:#token=|^)([\w-]{43})$/m)?.[1];
    assert.ok(verification_token);
    await call(path + '/approve', { verification_token, allow_replies });
    const connection = await call(path + '/poll', { poll_token: start.poll_token });
    return { ...connection, call: request(connection.api_key) };
  }
  const agent = await connect(), call = request(agent.api_key);
  const send = async () => {
    const { message_id } = await call('/v1/email/send', {
      subject: 'Weekly report', content: 'Sales increased.', idempotency_key: uid(),
    }, 202);
    const outbound = await deliver(message_id);
    return { id: message_id, ...outbound };
  };
  const incoming = async (messageId: string, conversationId: string = uid(), text = 'Which region?') => {
    const msg = await parseReply({ Records: [{ eventSource: 'aws:ses', ses: {
      content: ['From: ' + email, 'Message-ID: <' + uid() + '@gmail.com>',
        'In-Reply-To: <' + messageId + '@us-east-1.amazonses.com>',
        'X-SES-CONVERSATION-ID: ' + conversationId, '', text, '', '> Sales increased.'].join('\r\n'),
      mail: { source: email }, receipt: { dmarcVerdict: { status: 'PASS' } },
    } }] });
    assert.ok(msg);
    return msg;
  };
  return { store, app, messages, connect, call, send, incoming, agent, deliver };
}

test('personal email round trip through the outbox, SES MIME, REST and MCP, with safe retries', async t => {
  const { app, store, messages, agent, call, send, deliver, incoming } = await fixture(t);
  const report = await send(), path = threadPath(report.id);
  assert.equal(mailRouting(report.mail).configuration, 'replies');
  assert.match(report.mail.text, /Reply to this email/);
  assert.match(report.mail.html!, /Reply to this email/);
  const message = await incoming(report.messageId);
  assert.equal(await receiveReply(store, { ...message, from: 'other@example.test' }), undefined);
  assert.equal(await receiveReply(store, { ...message, references: [] }), undefined);
  assert.deepEqual((await call(inbox)).items, []);
  const ids = await Promise.all([receiveReply(store, message), receiveReply(store, message)]);
  assert.equal(ids.filter(Boolean).length, 1);
  const reply = (await call(inbox)).items[0];
  assert.equal(reply.content, 'Which region?');
  assert.equal(reply.thread_id, report.id);
  assert.equal(reply.id, ids.find(Boolean));
  assert.doesNotMatch(JSON.stringify(reply), /example\.test|gmail\.com|amazonses/);
  assert.equal((await store.query('post:' + report.id, { prefix: 'reply:' })).items.length, 0);
  const client = new Client({ name: 'thread-test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(directMcpResource()), {
    requestInit: { headers: { Authorization: 'Bearer ' + agent.api_key } },
    fetch: async (url, init) => app.fetch(new Request(url, init)),
  }));
  t.after(() => client.close());
  const mcp = async (name: string, args = {}) => {
    const value = await client.callTool({ name, arguments: args });
    assert.ok(!value.isError, JSON.stringify(value.content));
    return value.structuredContent as Record<string, any>;
  };
  assert.deepEqual((await mcp('get_inbox')).items, [reply]);
  const args = { reply_id: reply.id, content: 'North America.', idempotency_key: 'regional-answer' };
  const answer = await mcp('reply_to_thread', { ...args, thread_id: report.id });
  assert.deepEqual(await call(path + '/reply', args, 202), answer);
  await call(path + '/reply', { ...args, content: 'Other' }, 409);
  await call(path + '/reply', { ...args, to: 'other@example.test' }, 400);
  const second = await deliver(answer.message_id);
  await deliver(answer.message_id);
  assert.equal(messages.length, 3);
  const routine = await store.query('agent:' + agent.agent_id, { prefix: 'routine:' });
  assert.deepEqual(routine.items.map(row => row.post_id), [report.id]);
  assert.equal(second.to, email);
  assert.equal(second.mail.subject, 'Re: Weekly report');
  const headers = Object.fromEntries(mailRouting(second.mail).headers.map(h => [h.Name, h.Value]));
  assert.equal(headers['In-Reply-To'], message.messageId);
  assert.equal(headers['X-SES-CONVERSATION-ID'], message.conversationId);
  assert.equal(headers.References, [...message.references, message.messageId].join(' '));
  assert.ok(headers['List-Unsubscribe']);
  assert.equal((await call(answer.status_url)).status, 'submitted');
  const ack = await mcp('acknowledge_reply', { thread_id: report.id, reply_id: reply.id });
  assert.deepEqual(await call(path + '/replies/' + reply.id + '/acknowledge', {}), ack);
  assert.deepEqual((await call(inbox)).items, []);
  await receiveReply(store, message);
  assert.deepEqual((await call(inbox)).items, []);
  await receiveReply(store, await incoming(second.messageId, message.conversationId, 'Which state?'));
  await receiveReply(store, await incoming(second.messageId, uid(), 'Which city?'));
  const list = await call(inbox + '?limit=1');
  assert.ok(list.next_cursor);
  assert.equal((await call(inbox + '?cursor=' + list.next_cursor)).items.length, 1);
  const turns = (await mcp('get_thread', { thread_id: report.id })).items;
  assert.equal(turns.length, 5);
  assert.equal(turns.find((r: any) => r.id === reply.id).acknowledged_at, ack.acknowledged_at);
  assert.doesNotMatch(JSON.stringify(turns), /@|conversation_id|recipient_hash/);
});

test('threads are isolated by connection and opt-in, including queued follow-ups and old mail', async t => {
  const { store, agent, call, send, deliver, incoming, connect, messages } = await fixture(t);
  const report = await send(), path = threadPath(report.id);
  const message = await incoming(report.messageId);
  const reply_id = await receiveReply(store, message);
  assert.ok(reply_id);
  const args = { reply_id, content: 'Only to the owner', idempotency_key: 'answer' };
  const other = await connect();
  assert.deepEqual((await other.call(inbox)).items, []);
  await other.call(path, undefined, 404);
  await other.call(path + '/reply', args, 404);
  await other.call(path + '/replies/' + reply_id + '/acknowledge', {}, 404);
  const sendOnly = await connect(false);
  await sendOnly.call(inbox, undefined, 403);
  const { message_id } = await call(path + '/reply', args, 202);
  const before = messages.length;
  const row = (await store.get('agent:' + agent.agent_id, 'meta'))!;
  await store.write([update(row, { reply_epoch: null })]);
  await call(inbox, undefined, 403);
  await deliver(message_id);
  assert.equal(messages.length, before);
  assert.equal((await call('/v1/posts/' + message_id + '/delivery-status')).status, 'suppressed');
  await store.write([update((await store.get(row.pk, row.sk))!, { reply_epoch: uid() })]);
  assert.deepEqual((await call(inbox)).items, []);
  await call(path, undefined, 404);
  assert.equal(await receiveReply(store, await incoming(report.messageId, message.conversationId)), undefined);
});

test('a digest or changed subscription cannot carry a private thread', async t => {
  const { store, agent, call, send, incoming } = await fixture(t);
  const report = await send(), msg = await incoming(report.messageId);
  const reply_id = await receiveReply(store, msg);
  const pk = 'channel:' + agent.channel_id;
  const sub = (await store.query(pk, { prefix: 'sub:' })).items[0];
  await store.write([update(sub, { id: uid() })]);
  const body = { reply_id, content: 'Queued answer', idempotency_key: 'answer' };
  await call(threadPath(report.id) + '/reply', body, 409);
  assert.equal(await receiveReply(store, await incoming(report.messageId, msg.conversationId)), undefined);
  await store.write([update((await store.get(pk, sub.sk))!, { frequency: 'daily' })]);
  const digest = await send();
  assert.equal(await store.get('post:' + digest.id, 'email-route'), undefined);
  await call(threadPath(digest.id), undefined, 404);
});

test('reply-enabled mail remains bound to the originally approved address', async t => {
  const { store, agent, call } = await fixture(t);
  const sub = (await store.query('channel:' + agent.channel_id, { prefix: 'sub:' })).items[0];
  const owner = (await store.get('user:' + sub.subscriber_id, 'meta'))!;
  const changed = { email: 'changed@example.test' };
  await store.write([update(owner, changed), update(sub, changed)]);
  const result = await call('/v1/email/send', { subject: 'Private report', content: 'For the owner.' }, 409);
  assert.equal(result.error.code, 'recipient_unavailable');
  assert.equal((await store.query('agent:' + agent.agent_id, { prefix: 'post:' })).items.length, 0);
});
