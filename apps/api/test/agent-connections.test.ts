import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { Delivery, type Job } from '../src/delivery.js';
import { connectionMilestone } from '../src/delivery-receipts.js';
import { suppressFeedback } from '../src/delivery-lambda.js';
import type { Mail } from '../src/delivery-format.js';
import { hash, update } from '../src/model.js';
import { directMcpResource } from '../src/mcp-endpoints.js';
import { LocalStore } from '../src/store.js';

function fixture() {
  const store = new LocalStore(), app = createApp(store);
  const messages: { to: string; mail: Mail }[] = [];
  const worker = new Delivery(store, { now: Date.now, enqueue: async () => {}, push: async () => {},
    mail: async (to, mail) => { messages.push({ to, mail }); } });
  const call = (path: string, body?: unknown, headers: Record<string,string> = {}, method = 'POST') =>
    app.request(path, { method, headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body) });
  const post = (path: string, body: unknown) => call('/v1/agent-connections' + path, body);
  const start = async (email: string) => {
    const response = await post('', { email, agent_name: 'Smoke agent' });
    assert.equal(response.status, 202);
    return await response.json();
  };
  const deliver = async (id: string) => {
    await worker.run({ kind: 'outbox', id: 'connection:' + id });
    const mail = messages.at(-1)!.mail;
    const proof = mail.text.match(/^([\w-]{43})$/m)?.[1];
    assert.ok(proof);
    const links = mail.text.match(/https?:\/\/[^\s]+/g);
    assert.ok(links);
    assert.ok(links.some(link => new URL(link).pathname === '/connect/approve/'));
    assert.ok(links.every(link => !link.includes(proof)));
    assert.ok(!mail.html?.match(/href="[^"]*[?#][^"]*"/));
    return proof;
  };
  return { app, store, messages, call, post, start, deliver, worker };
}

test('legacy mailbox keys, rotated keys and OAuth grants only send personal mail or check their own receipts', async (t) => {
  process.env.PUBLIC_AGENT_ONBOARDING = 'true';
  const f = fixture(); t.after(() => f.store.close());
  const email = 'delivery-only@example.test';
  const start = await f.start(email);
  assert.equal((await f.post('/approve', { verification_token: await f.deliver(start.request_id) })).status, 200);
  const poll = async () => (await f.post('/poll', { poll_token: start.poll_token })).json();
  const connected = await poll(), headers = { Authorization: 'Bearer ' + connected.api_key };
  const key = (await f.store.get('key:' + hash(connected.api_key), 'meta'))!;
  const index = (await f.store.get('agent:' + connected.agent_id, 'cred:' + key.id))!;
  await f.store.write([update(key, { scopes: ['read', 'publish'] }), update(index, { scopes: ['read', 'publish'] })]);
  const scopes = ['email:send:personal', 'delivery:read:own'];
  assert.deepEqual((await poll()).scopes, scopes);
  const profile = await (await f.call('/v1/me', undefined, headers, 'GET')).json();
  assert.deepEqual(Object.keys(profile).sort(), ['channel_ids','id','kind','name','scopes']);
  assert.deepEqual(profile.scopes, scopes);
  const mail = { subject: 'Status', content: 'Current report', idempotency_key: 'test-message' };
  const sent = await f.call('/v1/email/send', mail, headers);
  assert.equal(sent.status, 202);
  const receipt = await sent.json();
  const channel = (await f.store.get('channel:' + connected.channel_id, 'meta'))!;
  const ownerSub = (await f.store.get(channel.pk, 'sub:' + channel.owner_id))!;
  const foreignSub = { ...ownerSub, sk:'sub:foreign', id:'stale', subscriber_id:'foreign', email:'foreign@example.test' };
  await f.store.write([update(ownerSub, { push:true }), { put:foreignSub }]);
  const jobs: Job[] = [];
  f.worker.io.enqueue = async items => { jobs.push(...items); };
  f.worker.io.push = async () => { assert.fail('The agent was approved for email only.'); };
  await f.worker.run({ kind:'outbox', id:receipt.message_id });
  assert.equal(jobs.length, 1);
  await f.worker.run(jobs[0]);
  await f.worker.run({ kind:'recipient', channel:channel.id, post:receipt.message_id, user:'foreign', subscription:foreignSub.id });
  assert.deepEqual(f.messages.map(message=>message.to), [email, email]);
  assert.equal((await f.call(receipt.status_url, undefined, headers, 'GET')).status, 200);
  assert.equal((await (await f.call('/v1/email/send', mail, headers)).json()).message_id, receipt.message_id);
  assert.equal((await f.call('/v1/email/send', { ...mail, channel: 'unknown' }, headers)).status, 404);
  assert.equal((await f.call('/v1/email/send', { ...mail, blocks: [{ type:'attachment', attachment_id:'fixture' }] }, headers)).status, 403);
  for (const path of ['/v1/posts/' + receipt.message_id, '/v1/feed', '/v1/channels', '/v1/channels/' + connected.channel_id,
    '/v1/channels/' + connected.channel_id + '/posts', '/v1/posts/' + receipt.message_id + '/replies',
    '/v1/attachments/fixture/download','/v1/workspaces','/v1/me/export','/v1/public/fixture/posts','/v1/agents/' + connected.agent_id]) {
    assert.equal((await f.call(path, undefined, headers, 'GET')).status, 403, path);
  }
  for (const path of ['/v1/posts','/v1/attachments/upload','/v1/channels','/v1/agents','/v1/posts/' + receipt.message_id + '/replies'])
    assert.equal((await f.call(path, {}, headers)).status, 403, path);

  const challenge = await (await f.call('/auth/start', { email })).json();
  const login = await f.call('/auth/verify', { email, challenge: challenge.challenge, code: challenge.dev_code });
  const cookie = { Cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const agentPath = '/v1/agents/' + connected.agent_id;
  assert.equal((await f.call(agentPath, undefined, {}, 'GET')).status, 401);
  assert.equal((await (await f.call(agentPath, undefined, cookie, 'GET')).json()).id, connected.agent_id);
  const workspace = await (await f.call('/v1/workspaces', { name: 'Other workspace' }, cookie)).json();
  assert.equal((await f.call(agentPath, undefined, { ...cookie, 'X-Workspace-Id': workspace.id }, 'GET')).status, 404);
  const keyPath = '/v1/agents/' + connected.agent_id + '/credentials';
  assert.deepEqual((await (await f.call(keyPath, undefined, cookie, 'GET')).json()).items[0].scopes, scopes);
  assert.equal((await f.call(keyPath, { scopes:['read','publish','update'] }, cookie)).status, 400);
  const rotated = await (await f.call(keyPath, {}, cookie)).json();
  assert.deepEqual(rotated.scopes, scopes);
  assert.equal((await f.call('/v1/feed', undefined, { Authorization:'Bearer ' + rotated.secret }, 'GET')).status, 403);
  const readOnly = await (await f.call(keyPath, { scopes:['delivery:read:own'] }, cookie)).json();
  const statusHeaders = { Authorization:'Bearer ' + readOnly.secret };
  assert.equal((await f.call('/v1/email/send', mail, statusHeaders)).status, 403);
  assert.equal((await f.call(receipt.status_url, undefined, statusHeaders, 'GET')).status, 200);

  const manual = await (await f.call('/v1/agents', { name:'Dashboard agent' }, cookie)).json();
  const manualKey = await (await f.call('/v1/agents/' + manual.id + '/credentials', {}, cookie)).json();
  const manualHeaders = { Authorization:'Bearer ' + manualKey.secret };
  const other = await (await f.call('/v1/email/send', mail, manualHeaders)).json();
  assert.equal((await f.call(other.status_url, undefined, headers, 'GET')).status, 404);
  assert.equal((await f.call('/v1/posts/' + other.message_id, undefined, manualHeaders, 'GET')).status, 200);
  assert.equal((await f.call('/v1/channels', undefined, manualHeaders, 'GET')).status, 200);

  const oauth = 'af_oat_legacy-grant-for-connection-test';
  const resource = directMcpResource();
  await f.store.write([{ put:{ pk:'OAUTH#TOKEN#' + hash(oauth), sk:'META', expires_at:Date.now()+60000,
    resource, credential_hash:hash(connected.api_key) } }]);
  assert.equal((await f.call('/v1/me', undefined, { Authorization:'Bearer '+oauth }, 'GET')).status, 403);
  for (const authorization of [headers.Authorization, 'Bearer '+oauth]) {
    const client = new Client({ name:'private-mail-test', version:'1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(resource), {
      requestInit:{ headers:{ Authorization:authorization } }, fetch:async (input, init)=>f.app.fetch(new Request(input, init)),
    }));
    try {
      assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(),
        ['get_agent_profile','get_delivery_status','send_email_to_me']);
      const sent = await client.callTool({ name:'send_email_to_me', arguments:mail });
      assert.equal((sent.structuredContent as { message_id: string }).message_id, receipt.message_id);
      const deniedReceipt = await client.callTool({ name:'get_delivery_status', arguments:{ message_id:other.message_id } });
      assert.equal(deniedReceipt.isError, true);
      const own = await client.callTool({ name:'get_delivery_status', arguments:{ message_id:receipt.message_id } });
      assert.equal((own.structuredContent as { message_id: string }).message_id, receipt.message_id);
      const unavailable = await client.callTool({ name:'get_post', arguments:{ id:other.message_id } });
      assert.equal(unavailable.isError, true);
    } finally { await client.close(); }
  }
});

test('mailbox approval creates one private inbox agent and permits a retry without a second credential', async (t) => {
  process.env.PUBLIC_AGENT_ONBOARDING = 'true';
  process.env.PUBLIC_SIGNUP = 'false';
  const f = fixture(); t.after(() => f.store.close());
  const email = 'approved@example.test';
  const { poll_token, request_id, expires_at, poll_interval_seconds } = await f.start(email);
  assert.equal(poll_interval_seconds, 5);
  assert.ok(Date.parse(expires_at) > Date.now());
  assert.equal(await f.store.get('email:' + hash(email), 'meta'), undefined);
  const poll = () => f.post('/poll', { poll_token });
  assert.equal((await poll()).status, 202);
  const verification_token = await f.deliver(request_id);
  assert.equal(f.messages[0].to, email);
  const invitation = f.messages[0].mail;
  assert.equal(invitation.subject, 'An agent wants to email you');
  assert.match(invitation.text, /“Smoke agent” would like to email you updates/);
  assert.match(invitation.html!, />Open confirmation<\/a>/);
  assert.ok(invitation.text.includes(request_id));
  assert.ok(!JSON.stringify(f.messages).includes(poll_token));
  await f.worker.run({ kind: 'outbox', id: 'connection:' + request_id });
  assert.equal(f.messages.length, 1);

  assert.equal((await f.post('/review', { verification_token: poll_token })).status, 410);
  assert.equal((await f.post('/approve', { verification_token: poll_token })).status, 410);
  assert.equal((await f.post('/poll', { poll_token: verification_token })).status, 410);
  assert.equal((await f.call('/v1/agent-connections/approve', undefined, {}, 'GET')).status, 404);
  const review = await (await f.post('/review', { verification_token })).json();
  assert.equal(review.status, 'pending');
  assert.equal(review.agent_name, 'Smoke agent');
  assert.equal(review.email, email);
  assert.deepEqual(review.scopes, ['email:send:personal', 'delivery:read:own']);
  assert.equal((await poll()).status, 202);
  assert.equal(await f.store.get('email:' + hash(email), 'meta'), undefined);
  const approvals = await Promise.all(Array.from({ length: 4 }, () => f.post('/approve', { verification_token })));
  const connected = await (await poll()).json();
  for (const r of approvals) assert.deepEqual(await r.json(), { status: 'approved', agent_id: connected.agent_id });
  assert.equal((await (await f.post('/review', { verification_token })).json()).agent_id, connected.agent_id);
  assert.equal(connected.status, 'connected');
  assert.match(connected.api_key, /^af_[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(await (await poll()).json(), connected);
  const auth = { Authorization: 'Bearer ' + connected.api_key };
  const agent = await (await f.call('/v1/me', undefined, auth, 'GET')).json();
  assert.equal(agent.id, connected.agent_id);
  assert.deepEqual(agent.channel_ids, [connected.channel_id]);
  assert.deepEqual(agent.scopes, ['email:send:personal', 'delivery:read:own']);
  const credentialIndex = await f.store.query('agent:' + connected.agent_id, { prefix: 'cred:' });
  assert.equal(credentialIndex.items.length, 1);
  assert.equal(credentialIndex.items[0].credential_hash, hash(connected.api_key));
  assert.deepEqual(credentialIndex.items[0].scopes, agent.scopes);
  assert.equal((await f.call('/v1/agents', { name: 'Other' }, auth)).status, 403);
  const record = await f.store.get('agent-connection:' + hash(poll_token), 'meta');
  assert.ok(record);
  assert.ok(!JSON.stringify(record).includes(connected.api_key));
  const seed = record.credential_seed;
  assert.match(seed, /^[A-Za-z0-9_-]{43}$/);
  for (const data of [review, connected, agent, f.messages,
    await f.store.get('key:' + hash(connected.api_key), 'meta')])
    assert.ok(!JSON.stringify(data).includes(seed));
  const pollOnlyKey = 'af_' + createHash('sha256')
    .update('AgentPublish connection key\0' + poll_token).digest('base64url');
  assert.equal((await f.call('/v1/me', undefined, { Authorization: 'Bearer ' + pollOnlyKey }, 'GET')).status, 401);

  const challenge = await (await f.call('/auth/start', { email })).json();
  const login = await f.call('/auth/verify', { email, challenge: challenge.challenge, code: challenge.dev_code });
  assert.equal(login.status, 200);
  const cookie = { Cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const account = await (await f.call('/v1/me', undefined, cookie, 'GET')).json();
  assert.equal(account.personal_channel_id, connected.channel_id);
  assert.equal((await f.store.get('workspace:' + account.workspace_id, 'meta'))!.agent_count, 1);
  const other = await (await f.call('/v1/channels', { name: 'Separate channel' }, cookie)).json();
  assert.equal((await f.call('/v1/agents/' + agent.id, { channel_ids: [other.id] }, cookie, 'PATCH')).status, 400);
  assert.equal((await f.call('/v1/channels/' + other.id, undefined, auth, 'GET')).status, 403);
  await f.store.write([update(record, { ttl: 1 })]);
  assert.equal((await poll()).status, 410);
  assert.equal((await f.call('/v1/me', undefined, auth, 'GET')).status, 200);
  assert.equal((await f.call('/v1/agent-connections/current', undefined, auth, 'DELETE')).status, 204);
  assert.equal((await f.call('/v1/me', undefined, auth, 'GET')).status, 401);
  assert.equal((await poll()).status, 410);
  assert.equal((await f.store.get('workspace:' + account.workspace_id, 'meta'))!.agent_count, 0);
});

test('personal approval preserves email opt-out and suppression and permits a retry after explicit resubscription', async (t) => {
  process.env.PUBLIC_AGENT_ONBOARDING = 'true';
  const f = fixture(); t.after(() => f.store.close());
  const email = 'preferences@example.test';
  const first = await f.start(email);
  assert.equal((await f.post('/approve', { verification_token: await f.deliver(first.request_id) })).status, 200);
  const { channel_id } = await (await f.post('/poll', { poll_token: first.poll_token })).json();
  const challenge = await (await f.call('/auth/start', { email })).json();
  const login = await f.call('/auth/verify', { email, challenge: challenge.challenge, code: challenge.dev_code });
  const cookie = { Cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const prefs = '/v1/channels/' + channel_id + '/subscriptions';
  const disabled = await f.call(prefs, { frequency:'none' }, cookie);
  assert.equal(disabled.status, 201);
  const next = await f.start(email), verification_token = await f.deliver(next.request_id);
  const approve = () => f.post('/approve', { verification_token });
  const blocked = async (code: string) => {
    const response = await approve();
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, code);
    assert.equal((await f.post('/poll', { poll_token: next.poll_token })).status, 202);
  };
  await blocked('delivery_disabled');
  const { id } = await disabled.json();
  assert.equal((await f.call('/v1/subscriptions/' + id, undefined, cookie, 'DELETE')).status, 204);
  await blocked('delivery_disabled');
  assert.equal((await f.call(prefs, { frequency:'instant' }, cookie)).status, 201);

  // Model provider feedback arriving between the preference check and the grant transaction.
  const suppression = { pk:'suppressed:' + hash(email), sk:'meta' };
  const write = f.store.write.bind(f.store);
  f.store.write = async ops => {
    if (ops.some(op => 'put' in op && op.put.status === 'approved')) {
      f.store.write = write;
      await write([{ put:suppression }]);
    }
    await write(ops);
  };
  await blocked('delivery_suppressed');
  await f.store.write([{ del:suppression }]);
  assert.equal((await approve()).status, 200);
  const connected = await (await f.post('/poll', { poll_token: next.poll_token })).json();
  assert.equal(connected.status, 'connected');
  await f.store.write([{ put:suppression }]);
  assert.equal((await approve()).status, 200);
  assert.equal((await (await f.post('/poll', { poll_token: next.poll_token })).json()).api_key, connected.api_key);
});

test('the emailed code confirms only its pending connection and creates one owner-only grant on retries', async (t) => {
  process.env.PUBLIC_AGENT_ONBOARDING = 'true';
  const f = fixture(); t.after(() => f.store.close());
  const email = 'code-owner@example.test';
  const { poll_token, request_id } = await f.start(email);
  const verification_token = await f.deliver(request_id);
  const mail = f.messages[0].mail;
  const code = mail.text.match(/^([0-9]{8})$/m)?.[1];
  assert.ok(code);
  assert.match(mail.text, /give this one-time connection code to “Smoke agent”/);
  assert.ok(mail.html?.includes(code));
  for (const body of [mail.text, mail.html!]) {
    assert.ok(body.indexOf('Approve in your browser') < body.indexOf(verification_token));
    assert.ok(body.indexOf(verification_token) < body.indexOf('Open confirmation'));
    assert.ok(body.indexOf('Open confirmation') < body.indexOf('Or approve with your agent'));
    assert.ok(body.indexOf('Or approve with your agent') < body.indexOf(code));
  }
  const verify = () => f.post('/approve-code', { poll_token, code });
  const poll = () => f.post('/poll', { poll_token });
  const foreign = await f.start('other-code-owner@example.test');
  await f.deliver(foreign.request_id);
  const foreignCode = f.messages[1].mail.text.match(/^([0-9]{8})$/m)![1];
  // Equal numeric codes, if drawn independently, still require the right
  // request's poll token. Check distinct values whenever the draws differ.
  if (code !== foreignCode) {
    assert.equal((await f.post('/approve-code', { poll_token: foreign.poll_token, code })).status, 400);
    assert.equal((await f.post('/poll', { poll_token: foreign.poll_token })).status, 202);
  }
  assert.deepEqual(await (await poll()).json(), { status: 'pending' });
  const review = await (await f.post('/review', { verification_token })).json();
  assert.deepEqual(Object.keys(review).sort(), ['email','agent_name','request_id','expires_at','scopes','status'].sort());
  assert.equal((await f.post('/approve-code', { poll_token: verification_token, code })).status, 410);
  assert.equal(await f.store.get('email:' + hash(email), 'meta'), undefined);
  for (const response of await Promise.all([verify(), verify(), verify()])) {
    assert.deepEqual(await response.json(), { status: 'approved' });
  }
  const connected = await (await poll()).json();
  assert.deepEqual(connected.scopes, ['email:send:personal', 'delivery:read:own']);
  assert.equal((await f.post('/approve', { verification_token })).status, 200);
  assert.deepEqual(await (await poll()).json(), connected);
  const agent = await f.store.get('agent:' + connected.agent_id, 'meta');
  assert.deepEqual(agent?.channel_ids, [connected.channel_id]);
  assert.equal((await f.store.get('workspace:' + agent?.workspace_id, 'meta'))?.agent_count, 1);
  const record = (await f.store.get('agent-connection:' + hash(poll_token), 'meta'))!;
  await f.store.write([update(record, { ttl: Math.floor(Date.now() / 1000) - 1 })]);
  assert.equal((await verify()).status, 410);
});

test('pending requests created before code approval can still authorize through the browser confirmation page', async (t) => {
  process.env.PUBLIC_AGENT_ONBOARDING = 'true';
  const f = fixture(); t.after(() => f.store.close());
  const { request_id, poll_token } = await f.start('legacy-link@example.test');
  const row = (await f.store.get('agent-connection:' + hash(poll_token), 'meta'))!;
  const event = (await f.store.get('outbox', 'connection:' + request_id))!;
  await f.store.write([
    update(row, { approval_code_digest: undefined, code_attempts_left: undefined }),
    update(event, { approval_code: undefined }),
  ]);
  const verification_token = await f.deliver(request_id);
  assert.doesNotMatch(f.messages[0].mail.text, /approve with your agent|one-time connection code|^[0-9]{8}$/im);
  assert.equal((await f.post('/approve-code', { poll_token, code: '12345678' })).status, 400);
  assert.equal((await f.post('/approve', { verification_token })).status, 200);
  assert.equal((await f.post('/poll', { poll_token })).status, 200);
});

test('code attempts are limited across concurrent requests while link approval remains available', async (t) => {
  process.env.PUBLIC_AGENT_ONBOARDING = 'true';
  const f = fixture(); t.after(() => f.store.close());
  const { poll_token, request_id } = await f.start('code-limit@example.test');
  const verification_token = await f.deliver(request_id);
  const code = f.messages[0].mail.text.match(/^([0-9]{8})$/m)![1];
  const wrong = (code[0] === '0' ? '1' : '0') + code.slice(1);
  const verify = (value: string) => f.post('/approve-code', { poll_token, code: value });
  for (const response of await Promise.all(Array.from({ length: 7 }, () => verify(wrong)))) {
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'invalid_approval_code');
  }
  const record = (await f.store.get('agent-connection:' + hash(poll_token), 'meta'))!;
  assert.equal(record.code_attempts_left, 0);
  assert.equal((await verify(code)).status, 400);
  assert.equal((await f.post('/poll', { poll_token })).status, 202);
  assert.equal((await f.post('/approve', { verification_token })).status, 200);
  assert.equal((await f.post('/poll', { poll_token })).status, 200);
});

test('code approval rechecks signup eligibility and suppression before provisioning a new owner', async (t) => {
  process.env.PUBLIC_AGENT_ONBOARDING = 'true';
  const f = fixture(); t.after(() => f.store.close());
  const email = 'code-eligibility@example.test';
  const { poll_token, request_id } = await f.start(email);
  await f.deliver(request_id);
  const code = f.messages[0].mail.text.match(/^([0-9]{8})$/m)![1];
  const verify = () => f.post('/approve-code', { poll_token, code });
  process.env.PUBLIC_AGENT_ONBOARDING = 'false';
  assert.equal((await verify()).status, 410);
  process.env.PUBLIC_AGENT_ONBOARDING = 'true';
  await f.store.write([{put:{pk:'suppressed:' + hash(email), sk:'meta'}}]);
  const suppressed = await verify();
  assert.equal(suppressed.status, 409);
  assert.equal((await suppressed.json()).error.code, 'delivery_suppressed');
  assert.equal((await f.post('/poll', { poll_token })).status, 202);
  assert.equal(await f.store.get('email:' + hash(email), 'meta'), undefined);
});

test('approval emails keep requester-supplied link targets out of both mail bodies', async (t) => {
  process.env.PUBLIC_AGENT_ONBOARDING = 'true';
  const f = fixture(); t.after(() => f.store.close());
  const agent_name = 'Release notes at https://example.test/untrusted';
  const start = await f.post('', { email: 'named-agent@example.test', agent_name });
  const { request_id, poll_token } = await start.json();
  const verification_token = await f.deliver(request_id);
  const { text, html } = f.messages[0].mail;
  assert.doesNotMatch(text, /example\.test\/untrusted/);
  assert.doesNotMatch(html!, /example\.test\/untrusted/);
  assert.doesNotMatch(text, /one-time connection code|^[0-9]{8}$/m);
  assert.equal((await f.post('/approve-code', { poll_token, code:'00000000' })).status, 400);
  assert.equal((await (await f.post('/review', { verification_token })).json()).agent_name, agent_name);
});

test('restricted, suppressed, expired and duplicate requests cannot claim an unapproved or different grant', async (t) => {
  process.env.PUBLIC_AGENT_ONBOARDING = 'false';
  process.env.PUBLIC_SIGNUP = 'false';
  process.env.BETA_EMAILS = 'invite@example.test';
  const f = fixture(); t.after(() => f.store.close());
  const muted = await f.start('uninvited@example.test');
  const mutedRow = (await f.store.get('agent-connection:' + hash(muted.poll_token), 'meta'))!;
  assert.equal(mutedRow.approval_code_digest, undefined);
  assert.deepEqual(await (await f.post('/poll', { poll_token: muted.poll_token })).json(), { status: 'pending' });
  assert.equal((await f.store.query('outbox')).items.length, 0);
  await f.store.write([{ put: { pk: 'suppressed:' + hash('invite@example.test'), sk: 'meta' } }]);
  const suppressed = await f.start('invite@example.test');
  const suppressedRow = (await f.store.get('agent-connection:' + hash(suppressed.poll_token), 'meta'))!;
  assert.equal(suppressedRow.approval_code_digest, undefined);
  assert.equal((await f.store.query('outbox')).items.length, 0);
  process.env.PUBLIC_AGENT_ONBOARDING = 'true';
  const email = 'existing@example.test';
  const first = await f.start(email), other = await f.start(email);
  const firstProof = await f.deliver(first.request_id);
  const otherProof = await f.deliver(other.request_id);
  assert.notEqual(firstProof, otherProof);
  assert.equal((await f.post('/approve', { verification_token: firstProof })).status, 200);
  assert.equal((await f.post('/poll', { poll_token: other.poll_token })).status, 202);
  const row = (await f.store.get('agent-connection:' + hash(other.poll_token), 'meta'))!;
  await f.store.write([update(row, { ttl: Math.floor(Date.now()/1000) - 1 })]);
  assert.equal((await f.post('/approve', { verification_token: otherProof })).status, 410);
  assert.equal((await f.post('/poll', { poll_token: other.poll_token })).status, 410);
  process.env.PUBLIC_AGENT_ONBOARDING = 'false';
  const fresh = await f.start(email);
  assert.equal((await f.post('/review', { verification_token: await f.deliver(fresh.request_id) })).status, 200);
  assert.equal((await f.post('', { email, agent_name: 'Too many requests' })).status, 429);
  assert.equal((await f.post('', { email, agent_name: 'Agent', scopes: ['update'] })).status, 400);
  assert.equal((await f.post('', { email, agent_name: 'Agent', channel_id: 'other' })).status, 400);
});

test('the owner sees pending requests, accepted sends, simulation, provider receipts and revoked access', async t => {
  process.env.PUBLIC_AGENT_ONBOARDING = 'true';
  process.env.PUBLIC_SIGNUP = 'true';
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const f = fixture();
  t.after(() => f.store.close());
  const email = 'digest-owner@example.test';
  const login = async (address: string) => {
    const challenge = await (await f.call('/auth/start', { email: address })).json();
    const response = await f.call('/auth/verify', { email: address, challenge: challenge.challenge, code: challenge.dev_code });
    return { Cookie: response.headers.get('set-cookie')!.split(';')[0] };
  };
  const [owner, stranger] = await Promise.all([login(email), login('second-owner@example.test')]);
  const pending = await f.start(email);
  const get = (path: string, headers: Record<string, string> = owner) => f.call(path, undefined, headers, 'GET');
  const pendingPath = '/v1/agent-connections/pending';
  assert.deepEqual((await (await get(pendingPath)).json()).items, [{
    request_id: pending.request_id, agent_name: 'Smoke agent', email, expires_at: pending.expires_at, status: 'pending',
  }]);
  assert.deepEqual((await (await get(pendingPath, stranger)).json()).items, []);
  const workspace = await (await f.call('/v1/workspaces', { name: 'Other workspace' }, owner)).json();
  const wrongWorkspace = { ...owner, 'X-Workspace-Id': workspace.id };
  assert.equal((await get(pendingPath, wrongWorkspace)).status, 404);
  assert.equal((await f.post('/approve', { verification_token: await f.deliver(pending.request_id) })).status, 200);
  const connection = await (await f.post('/poll', { poll_token: pending.poll_token })).json();
  const sender = { Authorization: 'Bearer ' + connection.api_key };
  const path = '/v1/agents/' + connection.agent_id + '/connection-status';
  const status = async () => (await get(path)).json();
  assert.deepEqual((await (await get(pendingPath)).json()).items, []);
  assert.equal((await get(path, sender)).status, 403);
  assert.equal((await get(path, stranger)).status, 404);
  assert.equal((await get(path, wrongWorkspace)).status, 404);
  assert.deepEqual(await status(), {
    approved_at: new Date().toISOString(), destination: email, first_send_received_at: null,
    credential_status: 'active', issued_credential_status: 'active', delivered_at: null, delivery_history_pending: false, last_attempt: null,
  });
  const send = (body: unknown) => f.call('/v1/email/send', body, sender);
  const sample = { subject: 'Runtime check', content: 'Sample', test: true, idempotency_key: 'setup-check' };
  assert.equal((await send({ ...sample, to: 'second-owner@example.test' })).status, 400);
  const { message_id: sampleId } = await (await send(sample)).json();
  const acceptedAt = new Date().toISOString();
  assert.deepEqual((await status()).last_attempt, {
    message_id: sampleId, accepted_at: acceptedAt, test: true, status: 'queued', provider_confirmation: false,
  });
  const pk = 'agent:' + connection.agent_id;
  assert.equal((await f.store.query(pk, { prefix: 'routine:' })).items.length, 0);
  const jobs: Job[] = [];
  f.worker.io.enqueue = async batch => { jobs.push(...batch); };
  await f.worker.run({ kind: 'outbox', id: sampleId });
  await f.worker.run(jobs.shift()!);
  assert.equal((await status()).last_attempt.status, 'simulated');
  assert.equal((await status()).delivered_at, null);
  assert.equal((await send({ ...sample, test: false })).status, 409);
  t.mock.timers.tick(1000);
  const routine = { subject: 'Digest', content: 'Saved research', idempotency_key: 'reddit-1' };
  const { message_id } = await (await send(routine)).json();
  const sub = (await f.store.query('channel:' + connection.channel_id, { prefix: 'sub:' })).items[0];
  // A local transport stands in for a provider that acknowledges submission
  // and confirms the recipient's mail server in a separate callback.
  f.worker.io.simulated = false;
  f.worker.io.mail = async (to, mail) => {
    f.messages.push({ to, mail });
    return { status: 'submitted', messageId: 'digest-ack' };
  };
  await f.worker.run({ kind: 'outbox', id: message_id });
  await f.worker.run(jobs.shift()!);
  assert.equal((await status()).last_attempt.status, 'submitted');
  assert.equal((await status()).delivered_at, null);
  await suppressFeedback(f.store, { eventType: 'Delivery', mail: { messageId: 'digest-ack' } });
  assert.equal((await status()).delivered_at, new Date().toISOString());
  assert.equal((await status()).last_attempt.status, 'delivered');
  assert.equal((await status()).last_attempt.provider_confirmation, true);
  assert.equal((await status()).first_send_received_at, acceptedAt);
  const activity = (await status()).last_attempt.accepted_at;
  t.mock.timers.tick(86400000);
  // Even if delivery later becomes unavailable, retrying an accepted run retrieves its ID.
  await f.store.write([update(sub, { email: 'second-owner@example.test' })]);
  assert.equal((await send({ ...routine, idempotency_key: 'different-run' })).status, 409);
  assert.equal((await (await send(routine)).json()).message_id, message_id);
  assert.equal((await status()).last_attempt.accepted_at, activity);
  assert.equal((await f.store.query(pk, { prefix: 'routine:' })).items.length, 1);
  assert.equal(f.messages.filter(message => message.mail.subject === 'Digest').length, 1);
  assert.ok(f.messages.every(message => message.to === email));
  await suppressFeedback(f.store, { eventType: 'Bounce', mail: { messageId: 'digest-ack' } });
  assert.equal((await status()).last_attempt.status, 'bounced');
  assert.equal((await f.call('/v1/agent-connections/current', undefined, sender, 'DELETE')).status, 204);
  assert.equal((await status()).credential_status, 'revoked');
  assert.equal((await send(routine)).status, 401);
  const expiring = await f.start(email);
  t.mock.timers.tick(16 * 60000);
  assert.deepEqual((await (await get(pendingPath)).json()).items, [{
    request_id: expiring.request_id, agent_name: 'Smoke agent', email, expires_at: expiring.expires_at, status: 'expired',
  }]);
  assert.equal((await f.post('/poll', { poll_token: expiring.poll_token })).status, 410);
});

test('older connections recover a retained delivery from earlier receipts in bounded pages', async t => {
  const store = new LocalStore();
  t.after(() => store.close());
  const pk = 'agent:earlier';
  await store.write([{ put: { pk, sk: 'meta', id: 'earlier' } }]);
  const agent = (await store.get(pk, 'meta'))!;
  const delivered_at = '2026-10-01T12:00:05.000Z';
  for (let index = 0; index < 31; index++) {
    const postId = String(index).padStart(2, '0');
    await store.write([{ put: { pk, sk: 'post:' + postId, post_id: postId } }]);
  }
  await store.write([{ put: { pk: 'post:00', sk: 'delivery:one', status: 'delivered', updated_at: delivered_at } }]);
  assert.deepEqual(await connectionMilestone(store, agent), { delivered_at: null, delivery_history_pending: true });
  assert.deepEqual(await connectionMilestone(store, agent), { delivered_at, delivery_history_pending: false });
  await store.write([{ del: { pk: 'post:00', sk: 'delivery:one' } }]);
  assert.deepEqual(await connectionMilestone(store, agent), { delivered_at, delivery_history_pending: false });
});

test('expired and rotated personal credentials show whether any approved key can still send', async t => {
  process.env.PUBLIC_AGENT_ONBOARDING = 'true';
  const f = fixture();
  t.after(() => f.store.close());
  const email = 'rotating-sender@example.test';
  const pending = await f.start(email);
  await f.post('/approve', { verification_token: await f.deliver(pending.request_id) });
  const connection = await (await f.post('/poll', { poll_token: pending.poll_token })).json();
  const challenge = await (await f.call('/auth/start', { email })).json();
  const login = await f.call('/auth/verify', { email, challenge: challenge.challenge, code: challenge.dev_code });
  const cookie = { Cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const agentPath = '/v1/agents/' + connection.agent_id;
  const status = async () => (await f.call(agentPath + '/connection-status', undefined, cookie, 'GET')).json();
  const key = (await f.store.get('key:' + hash(connection.api_key), 'meta'))!;
  const index = (await f.store.get('agent:' + connection.agent_id, 'cred:' + key.id))!;
  const expired = { expires_at: new Date(Date.now() - 1000).toISOString() };
  await f.store.write([update(index, expired), update(key, expired)]);
  const attempt = await f.call('/v1/email/send', { subject: 'Digest', content: 'Saved' },
    { Authorization: 'Bearer ' + connection.api_key });
  assert.equal(attempt.status, 401);
  const failure = (await attempt.json()).error;
  assert.equal(failure.code, 'credential_expired');
  assert.match(failure.message, /new connection on the sender/);
  assert.equal((await f.post('/poll', { poll_token: pending.poll_token })).status, 410);
  const credentialPath = agentPath + '/credentials';
  await f.call(credentialPath, { scopes: ['delivery:read:own'] }, cookie);
  assert.equal((await status()).credential_status, 'expired');
  const replacement = await (await f.call(credentialPath, {}, cookie)).json();
  await f.call(credentialPath + '/' + key.id, undefined, cookie, 'DELETE');
  assert.equal((await status()).issued_credential_status, 'revoked');
  assert.equal((await status()).credential_status, 'active');
  assert.equal((await f.call('/v1/email/send', { subject: 'Replacement', content: 'Saved' },
    { Authorization: 'Bearer ' + replacement.secret })).status, 202);
  await f.call(agentPath, undefined, cookie, 'DELETE');
  assert.equal((await status()).credential_status, 'revoked');
  assert.equal((await f.call('/v1/me', undefined, { Authorization: 'Bearer ' + replacement.secret }, 'GET')).status, 401);
});
