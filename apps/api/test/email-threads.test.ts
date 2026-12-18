import { rawChecklist } from '../src/checklist-mail.js';
import { strict as assert } from 'node:assert';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { Delivery, type Job } from '../src/delivery.js';
import { mailRouting, sendReport } from '../src/delivery-lambda.js';
import { SESv2Client, type SendEmailCommand } from '@aws-sdk/client-sesv2';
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

test('only a confirmed raw mail permission failure falls back to the linked checklist', async t => {
  process.env.SES_FROM = 'agent@agentpublish.ai';
  process.env.SES_FROM_NAME = 'AgentPublish';
  t.after(() => {
    delete process.env.SES_FROM;
    delete process.env.SES_FROM_NAME;
  });
  const client = new SESv2Client({ region: 'us-east-1' });
  t.after(() => client.destroy());
  const mail = { subject: 'Report', text: 'Manage checklist', html: '<p>Manage checklist</p>', amp: 'AMP only' };
  const calls: SendEmailCommand[] = [];
  let failure = Object.assign(new Error('not authorized to perform ses:SendRawEmail on resource'), {
    name: 'AccessDeniedException',
  });
  t.mock.method(client, 'send', async (command: SendEmailCommand) => {
    calls.push(command);
    if (command.input.Content?.Raw) throw failure;
    return { MessageId: 'linked' };
  });
  assert.equal((await sendReport(email, mail, 'job', client)).MessageId, 'linked');
  assert.equal(calls.length, 2);
  assert.ok(calls[0].input.Content?.Raw);
  const from = 'AgentPublish <agent@agentpublish.ai>';
  for (const call of calls) assert.equal(call.input.FromEmailAddress, from);
  const raw = Buffer.from(calls[0].input.Content.Raw.Data!).toString();
  assert.equal(raw.split('\r\n')[0], 'From: ' + from);
  assert.throws(() => rawChecklist(mail, process.env.SES_FROM!, email, [], 'Name\r\nBcc: other@example.test'));
  assert.equal(calls[1].input.Content?.Simple?.Body?.Html?.Data, mail.html);
  assert.deepEqual(calls[0].input.Destination, calls[1].input.Destination);
  assert.deepEqual(calls[0].input.EmailTags, calls[1].input.EmailTags);
  failure = Object.assign(new Error('timeout'), { name: 'TimeoutError' });
  await assert.rejects(sendReport(email, mail, 'job', client), /timeout/);
  assert.equal(calls.length, 3);
  failure = Object.assign(new Error('blocked'), { name: 'MessageRejected' });
  await assert.rejects(sendReport(email, mail, 'job', client), /blocked/);
  assert.equal(calls.length, 4);
});

test('a release agent can discover, publish and read checklists across MCP and REST', async t => {
  const { app, agent, call } = await fixture(t);
  assert.equal((await call('/v1/me')).capabilities.checklists, true);
  const client = new Client({ name: 'release-monitor', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(directMcpResource()), {
    requestInit: { headers: { Authorization: 'Bearer ' + agent.api_key } },
    fetch: async (input, init) => app.fetch(new Request(input, init)),
  }));
  t.after(() => client.close());
  const tools = (await client.listTools()).tools;
  assert.ok(tools.find(x => x.name === 'send_email_to_me')?.inputSchema.properties?.checklist);
  assert.ok(tools.find(x => x.name === 'send_email_to_me')?.inputSchema.properties?.design);
  assert.ok(tools.find(x => x.name === 'send_email_to_me')?.inputSchema.properties?.email_only);
  assert.ok(tools.some(x => x.name === 'get_checklist_status'));
  const body = { subject: 'Release readiness', content: 'Review the build.', idempotency_key: uid(), email_only: true,
    design: { logo_url: 'https://static.example.org/delivery.png', accent: '#873215' },
    checklist: { items: [{ id: 'build_12', label: 'Review failed checks' }], timezone: 'Europe/London' } };
  const send = (args: Record<string, unknown>) => client.callTool({ name: 'send_email_to_me', arguments: args });
  assert.equal((await send({ ...body, channel: 'shared' })).isError, true);
  const mcp = await send(body);
  const rest = await call('/v1/email/send', body, 202);
  assert.equal((mcp.structuredContent as { message_id: string }).message_id, rest.message_id);
  const args = { ids: ['build_12'] };
  const status = await client.callTool({ name: 'get_checklist_status', arguments: args });
  assert.deepEqual(status.structuredContent, await call('/v1/email/checklist/status', args));
});

test('email-only owner reports keep tasks, source links and unsubscribe without web controls', async t => {
  process.env.SES_FROM = 'bot@example.test';
  t.after(() => { delete process.env.SES_FROM; });
  const { call, deliver, store, agent } = await fixture(t);
  assert.equal((await call('/v1/me')).capabilities.email_only, true);
  const send = '/v1/email/send';
  const body = { subject: 'Daily list', content: 'Review your inbox.', format: 'text', email_only: true };
  const source = 'https://example.test/thread';
  const checklist = { items: [{ id: 'a', label: 'Confirm date', url: source }] };
  await call(send, { ...body, channel: uid() }, 403);
  await call(send, { ...body, recipient_id: uid() }, 403);
  await call(send, { ...body, content: 'x'.repeat(16001) }, 400);
  await call(send, { ...body, checklist, content: 'x'.repeat(2049) }, 400);
  for (const list of [undefined, checklist]) {
    const request = { ...body, idempotency_key: uid(), design: { brand: 'Studio' }, checklist: list };
    const { message_id } = await call(send, request, 202);
    assert.equal((await call(send, request, 202)).message_id, message_id);
    await call(send, { ...request, email_only: false }, 409);
    const { mail } = await deliver(message_id);
    for (const part of [mail.text, mail.html!, ...(list ? [mail.amp!] : [])]) {
      assert.match(part, /Review your inbox/);
      assert.match(part, /Unsubscribe/);
      assert.doesNotMatch(part, /Open report|Manage checklist|Manage this agent|\/dashboard\/|\/post\/\?|\/posts\/|Open the checklist below/);
      if (list) assert.match(part, /Confirm date/);
    }
    assert.match(mail.html!, /Studio/);
    if (list) {
      assert.ok(mail.text.includes(source) && mail.html!.includes(source));
      assert.match(mail.amp!, /type="checkbox"[\s\S]+name="choice"[\s\S]+>Save<\/button>/);
      assert.doesNotMatch(mail.text + mail.html, /\/email\/checklist\?token=/);
    } else assert.equal(mail.amp, undefined);
  }
  const sub = (await store.query('channel:' + agent.channel_id, { prefix: 'sub:' })).items[0];
  await store.write([update(sub, { frequency: 'daily' })]);
  await call(send, body, 409);
});

test('owner email designs are per message, safe, and work with or without tasks', async t => {
  process.env.SES_FROM = 'bot@example.test';
  t.after(() => { delete process.env.SES_FROM; });
  const { call, deliver } = await fixture(t);
  const send = '/v1/email/send';
  const design = { brand: 'Field & Studio', tagline: 'Operations', heading_font: 'serif',
    ink: '#132333', accent: '#243254', background: '#f8fafb', divider: '#ddeeff' };
  const body = { subject: 'My report · 2026-12-18', content: 'Release check', design, idempotency_key: uid() };
  assert.equal((await call('/v1/me')).capabilities.email_design, true);
  const badLogos = ['http://example.test/photo.jpg', 'data:image/png;base64,xxx', 'javascript:alert(1)',
    'https://127.0.0.1/a.png', 'https://me:secret@example.test/logo.png', 'https://example.test/logo.png?user=a',
    'https://example.test/a.png#x', 'https://example.test/image.svg', 'https://example.test/"onload="x.png'];
  for (const change of [{ brand: '<img>' }, { accent: '#123456;display:none' }, { accent: '#ffffff' },
    { heading_font: 'url(x)' }, { html: '<style>' }, { background: '#000000' }, ...badLogos.map(logo_url => ({ logo_url }))])
    await call(send, { ...body, design: { ...design, ...change } }, 400);
  await call(send, { ...body, channel: uid() }, 403);
  const { message_id } = await call(send, body, 202);
  await call(send, { ...body, design: { ...design, brand: 'Changed' } }, 409);
  const plain = (await deliver(message_id)).mail;
  assert.match(plain.html!, /Field &amp; Studio/);
  assert.equal(plain.amp, undefined);
  const checklist = { items: [{ id: 'release', label: 'Review changes' }] };
  for (const styled of [true, false]) {
    const { message_id } = await call(send, { ...body, design: styled ? design : undefined,
      idempotency_key: uid(), checklist }, 202);
    const { mail } = await deliver(message_id);
    for (const markup of [mail.html!, mail.amp!]) {
      if (styled) {
        assert.match(markup, /Field &amp; Studio/);
        assert.match(markup, /Georgia,serif/);
        assert.match(markup, /Friday, December 18, 2026/);
        assert.match(markup, /#243254/);
      } else {
        assert.doesNotMatch(markup, /Field &amp; Studio|#243254/);
        assert.match(markup, /background:#ffffff;color:#000000/);
        assert.match(markup, /AgentPublish/);
        assert.match(markup, /Friday, December 18, 2026/);
        assert.match(markup, /<h1[^>]*>My report<\/h1>/);
      }
      assert.doesNotMatch(markup, /text-decoration:\s*underline/);
      assert.match(markup, /Manage checklist/);
    }
    assert.match(mail.amp!, /type="checkbox"[\s\S]+name="choice"[\s\S]+>Save<\/button>/);
  }
});

test('logo and accent are independent on owner reports and interactive checklists', async t => {
  process.env.SES_FROM = 'bot@example.test';
  t.after(() => { delete process.env.SES_FROM; });
  const { call, deliver } = await fixture(t);
  const logo_url = 'https://static.example.test/brand/logo.png', accent = '#315840';
  const source = 'https://example.test/review';
  const checklist = { items: [{ id: 'a', label: 'Verify copy', url: source }] };
  for (const design of [{ logo_url }, { accent }, { logo_url, accent, brand: 'A & B' }]) {
    const body = { subject: 'Review', content: '[Project](https://example.test/project)', design,
      checklist, email_only: true, idempotency_key: uid() };
    const { message_id } = await call('/v1/email/send', body, 202);
    await call('/v1/email/send', { ...body, design: { ...design, logo_url: 'https://example.test/new.jpg' } }, 409);
    const { mail } = await deliver(message_id);
    const color = design.accent ?? '#000000';
    for (const part of [mail.html!, mail.amp!]) {
      assert.doesNotMatch(part, /text-decoration:\s*underline|Open report|Manage this agent/);
      if (design.logo_url) {
        assert.ok(part.includes(`<${part === mail.amp ? 'amp-img' : 'img'} src="${logo_url}"`));
        if (design.brand) assert.match(part, /alt="A &amp; B"/);
      } else assert.match(part, /AgentPublish/);
    }
    assert.ok(mail.html!.includes(`href="${source}" style="color:${color};text-decoration:none"`));
    assert.ok(mail.html!.includes(`href="https://example.test/project" style="color:${color};text-decoration:none`));
    assert.ok(mail.amp!.includes(`a{color:${color};text-decoration:none}`));
    assert.ok(mail.amp!.includes(`button{background:${color}`));
    assert.match(mail.amp!, /href="{{url}}" target="_blank">{{label}}<\/a>/);
    assert.ok(mail.text.includes(source) && !mail.text.includes(logo_url));
  }
});

test('owner checklist shares versioned actions across AMP, signed-in report and later digests', async t => {
  process.env.PUBLIC_SIGNUP = 'true';
  process.env.SES_FROM = 'bot@example.test';
  process.env.PUBLIC_API_URL = 'https://api.example.test';
  t.after(() => {
    delete process.env.SES_FROM;
    delete process.env.PUBLIC_API_URL;
    delete process.env.PUBLIC_SIGNUP;
  });
  const { app, store, connect, call, agent, deliver } = await fixture(t);
  const send = '/v1/email/send', status = '/v1/email/checklist/status';
  const task = { id: 'unique_1', label: 'Confirm <date>', url: 'https://example.test/source' };
  const checklist = { items: [task, { id: 'two', label: 'Send the report' }], timezone: 'America/New_York' };
  const body = { subject: 'My list ✓', content: 'Two items', format: 'text', checklist, idempotency_key: uid() };
  await call(send, { ...body, checklist: { items: [task, task] } }, 400);
  await call(send, { ...body, checklist: { items: [{ ...task, url: 'javascript:alert(1)' }] } }, 400);
  await call(send, { ...body, channel: uid() }, 403);
  const { message_id } = await call(send, body, 202);
  assert.equal((await call(send, body, 202)).message_id, message_id);
  await call(send, { ...body, checklist: { items: [task] } }, 409);
  const { mail } = await deliver(message_id);
  assert.match(mail.html!, /Manage checklist/);
  assert.match(mail.html!, /Confirm &lt;date&gt;/);
  assert.match(mail.text, /Confirm <date>/);
  assert.match(mail.amp!, /<amp-list [^>]*layout="container"/);
  assert.match(mail.amp!, /<div placeholder>.*Confirm &lt;date&gt;/s);
  assert.match(mail.html!, /<a href="https:\/\/example.test\/source"[^>]*>Confirm &lt;date&gt;<\/a>/);
  const checkControls = (html: string) => {
    const row = html.match(/<form\b.*?<\/form>/gs)?.find(form => form.includes('type="checkbox"'));
    assert.ok(row);
    assert.match(row, /class="row".*type="checkbox".*name="choice".*>Save<\/button>/s);
    assert.match(row, /value="tomorrow">Snooze 1 day/);
    assert.match(row, /value="week">Snooze 7 days/);
    assert.match(row, /value="dismissed">Dismiss/);
  };
  checkControls(mail.amp!);
  const token = mail.amp!.match(/token=([\w-]{43})/)![1];
  assert.ok(!mail.html!.includes(token) && !mail.text.includes(token));
  const raw = rawChecklist(mail, process.env.SES_FROM, email, mailRouting(mail).headers).toString();
  assert.equal(raw.split('\r\n')[0], 'From: bot@example.test');
  assert.match(raw, /List-Unsubscribe-Post: List-Unsubscribe=One-Click/);
  assert.match(raw, /text\/plain[\s\S]*text\/x-amp-html[\s\S]*text\/html/);
  assert.ok(raw.split('\r\n').every(x => x.length < 998));
  assert.throws(() => rawChecklist(mail, process.env.SES_FROM!, 'me@test\r\nBcc:other@test', []));
  const url = '/email/checklist?token=' + token;
  const cors = { 'AMP-Email-Sender': process.env.SES_FROM };
  const request = async (edit?: Record<string,string>, expected = 200) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(edit ?? {})) form.append(key, value);
    const res = await app.request(url, { method: edit ? 'POST' : 'GET', headers: cors, body: edit ? form : undefined });
    const data = await res.json();
    assert.equal(res.status, expected, JSON.stringify(data.error));
    if (expected === 200) assert.equal(res.headers.get('AMP-Email-Allow-Sender'), process.env.SES_FROM);
    return data.items;
  };
  assert.equal((await app.request(url)).status, 403);
  assert.equal((await app.request(url, { headers: { 'AMP-Email-Sender': 'other@test' } })).status, 403);
  assert.equal((await app.request(url + '&__amp_source_origin=bot%40example.test',
    { headers: { Origin: 'https://mail.google.com' } })).status, 200);
  const initial = (await request())[0];
  const done = { task_key: task.id, complete: 'done', choice: '', version: initial.version };
  await request({ ...done, task_key: 'other' }, 404);
  await request({ ...done, choice: 'tomorrow' }, 400);
  const completed = (await request(done))[0];
  assert.equal(completed.state, 'done');
  assert.deepEqual((await request(done))[0], completed);
  await request({ task_key: task.id, choice: 'week', version: initial.version }, 409);
  assert.equal((await request())[0].open, false);
  assert.equal((await call(status, { ids: [task.id] })).items[0].state, 'done');
  const other = await connect(false);
  assert.equal((await other.call(status, { ids: [task.id] })).items[0].state, 'open');
  const signIn = async (address: string) => {
    const auth = (path: string, data: object) => app.request('/auth/' + path, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const start = await (await auth('start', { email: address })).json();
    const response = await auth('verify', { email: address, challenge: start.challenge, code: start.dev_code });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie')!.split(';')[0];
  };
  const path = '/v1/posts/' + message_id + '/checklist';
  const checklistUrl = new URL(mail.html!.match(/href="([^"]+)"[^>]*>Manage checklist<\/a>/)![1]);
  assert.ok(checklistUrl.pathname.endsWith(path));
  assert.equal((await app.request(path, { headers: { Cookie: await signIn('other@example.test') } })).status, 404);
  const cookie = await signIn(email);
  const html = await app.request(path, { headers: { Cookie: cookie, Accept: 'text/html' } });
  const page = await html.text();
  assert.match(page, /Completed/);
  assert.match(page, /<button [^>]*>Reopen<\/button>/);
  checkControls(page);
  // The site sends Referrer-Policy: no-referrer. Without the page-level policy,
  // Chrome strips Origin on form POSTs and the server correctly rejects them.
  assert.match(page, /<meta name="referrer" content="same-origin">/);
  const blocked = await app.request(path, { method: 'POST', headers: { Cookie: cookie, Accept: 'text/html',
    Origin: 'null' }, body: new URLSearchParams({ task_key: task.id, version: completed.version, choice: 'open' }) });
  assert.equal(blocked.status, 403);
  const reopen = await app.request(path, { method: 'POST', headers: { Cookie: cookie, Accept: 'text/html',
    Origin: checklistUrl.origin }, body: new URLSearchParams({ task_key: task.id, version: completed.version, choice: 'open' }) });
  assert.equal(reopen.status, 303);
  const change = async (choice: string) => (await request({ task_key: task.id, choice, version: (await request())[0].version }))[0];
  const tomorrow = await change('tomorrow'), week = await change('week');
  assert.equal(week.state, 'snoozed');
  assert.equal(Date.parse(week.until) - Date.parse(tomorrow.until), 6 * 86400000);
  assert.equal((await change('dismissed')).state, 'dismissed');
  const next = await call(send, { ...body, idempotency_key: uid() }, 202);
  const nextMail = (await deliver(next.message_id)).mail;
  const nextUrl = '/email/checklist?token=' + nextMail.amp!.match(/token=([\w-]{43})/)![1];
  assert.equal((await (await app.request(nextUrl, { headers: cors })).json()).items[0].state, 'dismissed');
  const hash = (await import('../src/model.js')).hash;
  const cap = (await store.get('checklist-token:' + hash(token), 'meta'))!;
  await store.write([update(cap, { ttl: 1 })]);
  await request(undefined, 404);
  await app.request('/v1/agent-connections/current', { method: 'DELETE', headers: { Authorization: 'Bearer ' + agent.api_key } });
  assert.equal((await app.request(nextUrl, { headers: cors })).status, 404);
});
