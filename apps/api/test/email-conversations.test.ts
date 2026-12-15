import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { hasSignupInvitation } from '../src/auth.js';
import { Delivery, suppressKey } from '../src/delivery.js';
import type { Mail } from '../src/delivery-format.js';
import { mailRouting } from '../src/delivery-lambda.js';
import { directMcpResource } from '../src/mcp-endpoints.js';
import { authenticateAgent, contactScope, create, hash, profile, uid } from '../src/model.js';
import { parseReply, routeReply } from '../src/reply-lambda.js';
import { LocalStore, type Op } from '../src/store.js';

const sender = 'owner@example.test', guest = 'guest@example.test';
const opening = () => ({
  email: guest, subject: 'Campaign timing', content: 'Monday or Tuesday? <test>', idempotency_key: uid(),
});
const reference = (id: string) => '<' + id + '@email.amazonses.com>';
const reply = (id: string, text = 'Tuesday works.') => ({
  from: guest, text, messageId: '<' + uid() + '@example.test>', conversationId: uid(), references: [reference(id)],
});

class CheckedStore extends LocalStore {
  override async write(ops: Op[]) {
    const keys = ops.map(op => {
      const { pk, sk } = 'put' in op ? op.put : 'del' in op ? op.del : op.check;
      assert.notEqual(pk, 'user:undefined', 'a guest has no account partition');
      return JSON.stringify([pk, sk]);
    });
    assert.equal(new Set(keys).size, keys.length, 'DynamoDB only allows one operation per item per transaction');
    await super.write(ops);
  }
}

async function fixture(t: TestContext) {
  process.env.PUBLIC_SIGNUP = 'true';
  process.env.EMAIL_REPLIES = 'true';
  process.env.SES_REPLIES_CONFIG_SET = 'threaded';
  const store = new CheckedStore(), app = createApp(store);
  t.after(() => store.close());
  const request = (headers = {}) => async (path: string, body?: object, status = 200,
    method = body ? 'POST' : 'GET') => {
    const response = await app.request('/v1' + path, {
      method, headers: { ...headers, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
    });
    const data = response.status === 204 ? {} : await response.json();
    assert.equal(response.status, status, method + ' ' + path + ' ' + (data.error?.code ?? ''));
    return data;
  };
  async function login(email: string) {
    const auth = (step: string, fields: object) => app.request('/auth/' + step, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, ...fields }),
    });
    const start = await (await auth('start', {})).json();
    const response = await auth('verify', { challenge: start.challenge, code: start.dev_code });
    assert.equal(response.status, 200);
    return request({ Cookie: response.headers.get('set-cookie')!.split(';')[0] });
  }
  async function connect(email: string, agent_name: string) {
    const path = '/agent-connections', call = request();
    const pending = await call(path, { email, agent_name }, 202);
    const event = await store.get('outbox', 'connection:' + pending.request_id);
    await call(path + '/approve', { verification_token: event!.verification_token });
    const { api_key, agent_id } = await call(path + '/poll', { poll_token: pending.poll_token });
    const headers = { Authorization: 'Bearer ' + api_key };
    return { headers, agent_id, call: request(headers) };
  }
  const owner = await login(sender), agent = await connect(sender, 'Planning assistant');
  const sent: { to: string; mail: Mail; id: string }[] = [];
  const worker = new Delivery(store, {
    now: Date.now, enqueue: async () => assert.fail(), push: async () => assert.fail(),
    mail: async (to, mail) => {
      const id = uid();
      sent.push({ to, mail, id });
      return { status: 'submitted', messageId: id };
    },
  });
  const deliver = async (id: string) => {
    const job = { kind: 'outbox', id: 'contact:message:' + id } as const;
    const before = sent.length;
    await worker.run(job);
    await worker.run(job);
    assert.equal(sent.length, before + 1);
    assert.equal(sent[before].to, guest);
    return sent[before];
  };
  const start = (options = {}) => owner('/email-conversations', {
    ...opening(), agent_id: agent.agent_id, ...options,
  }, 201);
  return { app, store, owner, agent, login, connect, start, sent, worker, deliver, request };
}

test('an MCP opening reaches the recipient only after owner review and a verified reply enables one thread', async t => {
  const { app, store, owner, agent, sent, deliver, worker } = await fixture(t);
  process.env.PUBLIC_SIGNUP = 'false';
  const client = new Client({ name: 'email-conversations-test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(directMcpResource()), {
    requestInit: { headers: agent.headers }, fetch: async (input, init) => app.fetch(new Request(input, init)),
  }));
  t.after(() => client.close());
  const call = async (name: string, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result.content));
    return result.structuredContent as Record<string, any>;
  };
  const body = opening();
  const proposal = await call('start_email_conversation', body);
  const { id, contact_id, conversation_id } = proposal;
  const path = '/contacts/' + contact_id, thread = '/conversations/' + conversation_id;
  assert.equal(proposal.status, 'pending_approval');
  assert.equal(new URL(proposal.review_url).searchParams.get('contact'), contact_id);
  assert.deepEqual(await agent.call('/email-conversations', body), proposal);
  await agent.call('/email-conversations', { ...body, email: 'other@example.test' }, 409);
  assert.ok((await store.query('outbox')).items.every(item => item.email !== guest));
  assert.equal(await hasSignupInvitation(store, guest), false);
  assert.equal((await owner(path + '/drafts')).items[0].content, body.content);
  await agent.call(path + '/drafts/' + id + '/approve', { auto_send: true }, 403);
  await owner(path + '/drafts/' + id + '/approve', { auto_send: true });
  assert.equal((await call('start_email_conversation', body)).status, 'sent');
  const first = await deliver(id);
  assert.equal(first.mail.subject, body.subject);
  assert.equal(first.mail.html, undefined);
  assert.equal(first.mail.text, body.content + '\n\nReplies go to ' + sender +
    ' and may be handled automatically in this thread. Reply STOP to close it.');
  assert.equal(mailRouting(first.mail).configuration, 'threaded');
  const followup = { content: 'Do not follow up yet.', idempotency_key: uid() };
  assert.equal((await owner(thread)).items[0].content, body.content);
  await agent.call(thread, undefined, 404);
  await owner(thread + '/messages', followup, 409);
  await agent.call(thread + '/messages', followup, 404);
  const incoming = reply(first.id);
  const parse = (verdict: string, extra: string[] = []) => parseReply({ Records: [{ eventSource: 'aws:ses', ses: {
    mail: { source: guest, commonHeaders: { from: [guest] } }, receipt: { dmarcVerdict: { status: verdict } },
    content: [
      'From: ' + guest, 'Message-ID: ' + incoming.messageId, 'X-SES-CONVERSATION-ID: ' + incoming.conversationId,
      'In-Reply-To: ' + reference(first.id), ...extra, '', incoming.text, '', '> Quoted opening',
    ].join('\r\n'),
  } }] });
  assert.equal(await parse('FAIL'), undefined);
  assert.equal(await parse('PASS', ['Auto-Submitted: auto-replied']), undefined);
  assert.equal(await routeReply(store, { ...incoming, from: 'forwarded@example.test' }), undefined);
  assert.equal(await routeReply(store, { ...incoming, references: [reference(uid())] }), undefined);
  const list = (await owner('/contacts')).items;
  assert.equal(list.length, 1);
  assert.equal(list[0].email_only, true);
  assert.equal(list[0].email_state, 'waiting');
  const parsed = await parse('PASS');
  assert.ok(parsed);
  const accepted = (await Promise.all([routeReply(store, parsed), routeReply(store, parsed)])).filter(Boolean);
  assert.equal(accepted.length, 1);
  assert.equal((await owner('/contacts')).items[0].email_state, 'replied');
  assert.equal(await profile(store, 'email:' + hash(guest)), undefined);
  assert.equal(await hasSignupInvitation(store, guest), false);
  assert.deepEqual((await call('list_contacts')).items, []);
  const messages = (await call('get_messages')).items;
  assert.equal(messages.length, 1);
  assert.equal(messages[0].id, accepted[0]);
  assert.equal(messages[0].email, guest);
  assert.equal(messages[0].author, 'human');
  assert.equal(messages[0].content, incoming.text);
  assert.equal(messages[0].conversation_id, conversation_id);
  await agent.call(thread + '/messages', followup, 400);
  await agent.call(thread + '/drafts', followup, 400);
  const answer = { conversation_id, content: 'Great, Tuesday it is.\n\nCan we keep it under $95?', in_reply_to: messages[0].id, idempotency_key: uid() };
  const result = await call('respond_to_message', answer);
  assert.equal(result.status, 'sent');
  assert.deepEqual(await call('respond_to_message', answer), result);
  await agent.call(thread + '/messages', { ...followup, in_reply_to: messages[0].id }, 409);
  assert.deepEqual((await call('get_messages')).items, []);
  const last = await deliver(result.id);
  assert.equal(sent.length, 2);
  await worker.run({ kind: 'outbox', id: 'contact:message:' + messages[0].id });
  assert.equal(sent[2].to, sender);
  assert.equal(sent[2].mail.thread, undefined);
  assert.doesNotMatch(sent[2].mail.text + sent[2].mail.html, /Tuesday works|Quoted opening/);
  assert.equal(last.mail.subject, 'Re: ' + first.mail.subject);
  assert.equal(last.mail.text, answer.content);
  assert.equal(last.mail.html, undefined);
  assert.equal(mailRouting(last.mail).configuration, 'threaded');
  assert.equal(last.mail.thread?.conversationId, incoming.conversationId);
  assert.equal(last.mail.thread?.inReplyTo, incoming.messageId);
  const history = await call('get_conversation', { conversation_id });
  assert.deepEqual(history.items.map((item: { content: string }) => item.content), [body.content, incoming.text, answer.content]);
  assert.equal(history.items[2].author, 'agent');
  assert.equal(history.items[2].agent_name, 'Planning assistant');
  assert.doesNotMatch(JSON.stringify(history), /Quoted opening|recipient_hash|inReplyTo|grant_id/);
});

test('replying to one opening cannot authorize another topic, account, agent or general contact', async t => {
  const { owner, start, login, agent, connect, deliver, store } = await fixture(t);
  const body = { ...opening(), agent_id: agent.agent_id };
  const first = await start(body), second = await start({ subject: 'Other topic' });
  assert.deepEqual(await owner('/email-conversations', body), first);
  await owner('/email-conversations', { ...body, auto_send: true }, 409);
  const sent = await deliver(first.id), other = await deliver(second.id);
  const inbound = reply(sent.id);
  const in_reply_to = await routeReply(store, inbound);
  assert.ok(in_reply_to);
  assert.equal(await routeReply(store, {
    ...inbound, references: [reference(other.id)], messageId: '<cross@example.test>',
  }), undefined);
  const thread = '/conversations/' + first.conversation_id, path = '/contacts/' + first.contact_id;
  const item = { content: 'Thank you.', idempotency_key: uid(), in_reply_to };
  await agent.call('/conversations/' + second.conversation_id + '/messages', item, 404);
  assert.equal((await agent.call('/messages')).items[0].id, in_reply_to);
  await agent.call('/conversations', { contact_id: first.contact_id, subject: 'New', content: 'New', idempotency_key: uid() }, 403);
  const peer = await login(guest);
  assert.deepEqual((await peer('/contacts')).items, []);
  await peer(path + '/accept', {}, 404);
  await peer(thread, undefined, 404);
  assert.doesNotMatch(JSON.stringify(await peer('/me/export?limit=100')), /Campaign timing|Tuesday works/);
  const foreign = await connect(guest, 'Unrelated agent');
  await owner('/email-conversations', { ...opening(), agent_id: foreign.agent_id }, 404);
  await foreign.call(thread, undefined, 403);
  await owner(path + '/settings', {
    agent_id: foreign.agent_id, approve_agent_id: null, notify: true, auto_send: true,
  }, 403, 'PUT');
  const draft = await agent.call(thread + '/messages', item, 201);
  assert.equal(draft.status, 'pending_approval');
  assert.equal(await store.get('outbox', 'contact:message:' + draft.id), undefined);
  await owner(path + '/drafts/' + draft.id + '/approve', { auto_send: true }, 400);
  await owner(path + '/drafts/' + draft.id + '/approve', {});
  const reviewed = (await deliver(draft.id)).mail;
  assert.equal(reviewed.thread?.inReplyTo, inbound.messageId);
  assert.equal(reviewed.text, item.content);
  assert.equal(reviewed.html, undefined);
  const note = { content: 'One more thought — keep the <original> wording.', idempotency_key: uid() };
  const manual = await owner(thread + '/messages', note, 201);
  const mail = (await deliver(manual.id)).mail;
  assert.equal(mail.thread?.inReplyTo, inbound.messageId);
  assert.equal(mail.text, note.content);
  assert.equal(mail.html, undefined);
  await owner(path, {}, 204, 'DELETE');
  await agent.call(thread, undefined, 404);
  assert.equal(await routeReply(store, { ...inbound, messageId: '<late@example.test>' }), undefined);
});

test('STOP closes a single thread without notifying the agent or delivering queued replies', async t => {
  const { owner, start, deliver, agent, store, worker, sent } = await fixture(t);
  const first = await start({ auto_send: true }), other = await start({ subject: 'Independent topic' });
  const inbound = reply((await deliver(first.id)).id);
  const in_reply_to = await routeReply(store, inbound);
  const thread = '/conversations/' + first.conversation_id;
  const answer = await agent.call(thread + '/messages', { content: 'Queued answer', idempotency_key: uid(), in_reply_to }, 201);
  const stop = { ...inbound, text: 'STOP', messageId: '<stop@example.test>' };
  await routeReply(store, stop);
  await worker.run({ kind: 'outbox', id: 'contact:message:' + answer.id });
  assert.equal(sent.length, 1);
  assert.equal(await routeReply(store, { ...inbound, messageId: '<late@example.test>' }), undefined);
  await agent.call(thread, undefined, 404);
  assert.ok(await routeReply(store, reply((await deliver(other.id)).id)));
  const pending = (await agent.call('/messages')).items;
  assert.deepEqual(pending.map((m: { conversation_id: string }) => m.conversation_id), [other.conversation_id]);
  assert.equal((await owner('/conversations/' + other.conversation_id)).items.length, 2);
});

test('an agent cannot bypass review or send a rejected opening and delivery honors suppression', async t => {
  const { store, agent, start, owner, worker, sent } = await fixture(t);
  const body = opening();
  await agent.call('/email-conversations', { ...body, auto_send: true }, 400);
  await agent.call('/email-conversations', { ...body, agent_id: agent.agent_id }, 400);
  const first = await agent.call('/email-conversations', body, 201);
  await owner('/contacts/' + first.contact_id + '/drafts/' + first.id + '/reject', {});
  assert.equal((await agent.call('/email-conversations', body)).status, 'rejected');
  assert.ok((await store.query('outbox')).items.every(item => item.email !== guest));
  const next = await start();
  await store.write([create(suppressKey(guest), 'meta')]);
  await worker.run({ kind: 'outbox', id: 'contact:message:' + next.id });
  assert.deepEqual(sent, []);
  await owner('/email-conversations', { ...opening(), agent_id: agent.agent_id }, 409);
  process.env.EMAIL_REPLIES = 'false';
  await agent.call('/email-conversations', { ...opening(), email: 'other@example.test' }, 409);
});

test('an email reply leaves a separate contact with the same address private and owner deletion removes the thread', async t => {
  const { store, owner, agent, start, deliver, login } = await fixture(t);
  const existing = await login(guest);
  const regular = await owner('/contacts', { email: guest, agent_id: agent.agent_id }, 201);
  await existing('/contacts/' + regular.id + '/accept', {});
  const privateTopic = await existing('/conversations', {
    contact_id: regular.id, subject: 'Private topic', content: 'Unrelated history', idempotency_key: uid(),
  }, 201);
  const mail = await start();
  const incoming = reply((await deliver(mail.id)).id);
  assert.ok(await routeReply(store, incoming));
  await agent.call('/conversations/' + privateTopic.conversation_id, undefined, 404);
  assert.deepEqual((await agent.call('/contacts')).items, []);
  assert.equal((await existing('/contacts')).items[0].peer_agent_approved, false);
  assert.deepEqual((await owner('/me/export?limit=100')).items
    .filter((item: { conversation_id?: string }) => item.conversation_id === mail.conversation_id)
    .map((item: { content: string }) => item.content).sort(), [opening().content, incoming.text].sort());
  await owner('/me', { confirm: sender }, 204, 'DELETE');
  assert.equal(await profile(store, 'contact:' + mail.contact_id), undefined);
  assert.equal((await store.query('conversation:' + mail.conversation_id)).items.length, 0);
  assert.equal(await routeReply(store, { ...incoming, messageId: '<late@example.test>' }), undefined);
});

test('a rotated key cannot inherit a thread and revoking the original agent blocks late replies and queued mail', async t => {
  const { owner, store, start, agent, request, deliver, worker, sent } = await fixture(t);
  const active = await start({ auto_send: true }), waiting = await start(), queued = await start();
  const accepted = await routeReply(store, reply((await deliver(active.id)).id));
  assert.ok(accepted);
  const late = reply((await deliver(waiting.id)).id);
  const { secret } = await owner('/agents/' + agent.agent_id + '/credentials', {}, 201);
  const rotated = request({ Authorization: 'Bearer ' + secret });
  const thread = '/conversations/' + active.conversation_id;
  await rotated('/email-conversations', opening(), 403);
  await rotated('/messages', undefined, 403);
  await rotated(thread, undefined, 403);
  await rotated(thread + '/messages', { content: 'Spoof', idempotency_key: uid(), in_reply_to: accepted }, 403);
  assert.equal((await agent.call('/messages')).items[0].id, accepted);
  await agent.call('/agent-connections/current', undefined, 204, 'DELETE');
  assert.equal(await routeReply(store, late), undefined);
  assert.equal((await owner('/conversations/' + waiting.conversation_id)).items.length, 1);
  await worker.run({ kind: 'outbox', id: 'contact:message:' + queued.id });
  assert.equal(sent.length, 2);
});

test('STOP as the first reply never gives the agent a message or creates a guest account', async t => {
  const { store, agent, start, deliver, owner } = await fixture(t);
  const opening = await start();
  const optOut = reply((await deliver(opening.id)).id, 'Stop.');
  await routeReply(store, optOut);
  assert.equal(await routeReply(store, { ...optOut, messageId: '<later@example.test>', text: 'Later' }), undefined);
  assert.equal((await store.query('conversation:' + opening.conversation_id, { prefix: 'message:' })).items.length, 1);
  assert.deepEqual((await store.query('agent:' + agent.agent_id, { prefix: 'contact-inbox:' })).items, []);
  assert.deepEqual((await owner('/contacts')).items, []);
  assert.equal(await profile(store, 'email:' + hash(guest)), undefined);
  await agent.call('/conversations/' + opening.conversation_id, undefined, 403);
});

test('an older OAuth session cannot see a newly approved email thread', async t => {
  const { store, agent, start, deliver } = await fixture(t);
  await start({ subject: 'Earlier topic' });
  const secret = agent.headers.Authorization.slice('Bearer '.length);
  const earlier = await authenticateAgent(store, secret);
  const token = 'af_oat_' + uid();
  await store.write([create('OAUTH#TOKEN#' + hash(token), 'META', {
    credential_hash: hash(secret), contact_epoch: earlier.agent.contact_epoch, expires_at: Date.now() + 60000,
  })]);
  assert.ok((await authenticateAgent(store, token)).key.scopes.includes(contactScope));
  const next = await start({ auto_send: true });
  assert.ok(await routeReply(store, reply((await deliver(next.id)).id)));
  assert.ok(!(await authenticateAgent(store, token)).key.scopes.includes(contactScope));
  assert.equal((await agent.call('/messages')).items[0].conversation_id, next.conversation_id);
});

test('opening retries and owner review do not spend the hourly opening allowance twice', async t => {
  const { owner, agent, store } = await fixture(t);
  const first = opening();
  const draft = await agent.call('/email-conversations', first, 201);
  await owner('/contacts/' + draft.contact_id + '/drafts/' + draft.id + '/approve', {});
  for (let i = 1; i < 20; i++) await agent.call('/email-conversations', opening(), 201);
  assert.equal((await agent.call('/email-conversations', first)).status, 'sent');
  await agent.call('/email-conversations', opening(), 429);
  assert.equal((await store.query('outbox', { prefix: 'contact:message:' })).items.length, 1);
});
