import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { Delivery, type Job } from '../src/delivery.js';
import { directMcpResource } from '../src/mcp-endpoints.js';
import { hash } from '../src/model.js';
import { LocalStore } from '../src/store.js';

async function fixture() {
  process.env.PUBLIC_SIGNUP = 'true';
  const store = new LocalStore(), app = createApp(store);
  const messages: { to: string; text: string }[] = [], jobs: Job[] = [];
  const worker = new Delivery(store, {
    now: Date.now, enqueue: async items => { jobs.push(...items); },
    push: async () => assert.fail('Email-only credential attempted push'),
    mail: async (to, mail) => { messages.push({ to, text: mail.text }); },
  });
  const request = (auth: Record<string, string> = {}) =>
    (path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
      app.request('/v1' + path, { method, headers: { ...auth, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body) });
  const fromKey = (secret: string) => request({ Authorization: 'Bearer ' + secret });
  async function login(email: string) {
    const auth = (path: string, fields: object) => app.request('/auth/' + path, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, ...fields }) });
    const start = await (await auth('start', {})).json();
    const response = await auth('verify', { challenge: start.challenge, code: start.dev_code });
    assert.equal(response.status, 200);
    return request({ Cookie: response.headers.get('set-cookie')!.split(';')[0] });
  }
  const owner = await login('owner@example.test');
  const agent = await (await owner('/agents', { name: 'Reports', channel_ids: [] })).json();
  const keys = '/agents/' + agent.id + '/credentials';
  async function invite(email: string, name: string) {
    const created = await owner('/channels', { name, recipient_email: email });
    assert.equal(created.status, 201);
    const channel = await created.json();
    assert.equal(channel.purpose, 'approved_recipient');
    assert.equal(channel.recipient_hash, undefined);
    const invitation = (await (await owner('/channels/' + channel.id + '/invitations')).json()).items[0];
    await worker.run({ kind: 'outbox', id: 'invite:' + invitation.id });
    const token = messages.at(-1)!.text.match(/#token=([\w-]+)/)![1];
    const recipient = await login(email);
    const accept = async () => {
      const response = await recipient('/invitations/accept', { token, frequency: 'instant', push: true });
      assert.equal(response.status, 201);
      return response.json();
    };
    return { channel, token, recipient, accept };
  }
  const grant = async (id: string) => {
    const response = await owner(keys, { recipient_ids: [id] });
    assert.equal(response.status, 201);
    const key = await response.json();
    assert.deepEqual(key.scopes, ['email:send:approved', 'delivery:read:own']);
    return { key, send: fromKey(key.secret) };
  };
  return { store, app, owner, agent, invite, grant, keys, fromKey, worker, jobs, messages };
}

test('recipient consent and owner selection are both required, even on other keys of the same agent', async t => {
  const f = await fixture(); t.after(() => f.store.close());
  const { owner, keys } = f;
  const email = 'client@example.test';
  assert.equal((await owner('/channels', { name: 'Public', visibility: 'public', recipient_email: email })).status, 400);
  const { channel, token, recipient, accept } = await f.invite(email, 'Client');
  const id = channel.id, channelPath = '/channels/' + id;
  assert.equal((await owner('/invitations/accept', { token })).status, 404);
  assert.equal((await owner(channelPath + '/subscriptions', {})).status, 404);
  assert.equal((await owner(channelPath + '/invitations', { email: 'other@example.test' })).status, 403);
  assert.equal((await owner(channelPath, { visibility: 'unlisted' }, 'PATCH')).status, 400);
  assert.equal((await owner(keys, { recipient_ids: [id] })).status, 409);
  assert.equal((await owner(keys, { scopes: ['email:send:approved'] })).status, 400);
  assert.equal((await owner('/agents/' + f.agent.id, { channel_ids: [id] }, 'PATCH')).status, 404);
  assert.deepEqual((await (await owner('/email/recipients')).json()).items, []);
  const sub = await accept();
  assert.equal(sub.push, false);
  const other = await f.invite('another@example.test', 'Another');
  await other.accept();
  assert.equal((await (await owner('/email/recipients')).json()).items.length, 2);
  assert.equal((await recipient('/agents', { name: 'Other owner', channel_ids: [id] })).status, 404);
  const { key, send } = await f.grant(id);
  const broad = f.fromKey((await (await owner(keys, {})).json()).secret);
  assert.equal((await broad('/email/recipients')).status, 403);
  const message = { subject: 'Verified report', content: 'For one reader.', recipient_id: id, idempotency_key: 'report' };
  assert.equal((await broad('/email/send', message)).status, 403);
  for (const path of ['/channels', channelPath, '/feed', keys, '/me/export', '/workspaces'])
    assert.equal((await send(path)).status, 403);
  const profile = await (await send('/me')).json();
  assert.deepEqual(profile.channel_ids, []);
  assert.equal(profile.capabilities.approved_recipients, true);
  assert.deepEqual((await (await send('/email/recipients')).json()).items, [{ id, email, frequency: 'instant' }]);
  assert.equal((await send('/email/send', { ...message, recipient_id: other.channel.id })).status, 404);
  assert.equal((await send('/email/send', { ...message, recipient_id: undefined })).status, 403);
  assert.equal((await send('/email/send', { ...message, channel: id })).status, 400);
  assert.equal((await send('/email/send', { ...message, to: email })).status, 400);
  assert.equal((await send('/email/send', { ...message, blocks: [{ type: 'attachment', attachment_id: 'x' }] })).status, 403);
  const sent = await send('/email/send', message);
  assert.equal(sent.status, 202);
  const receipt = await sent.json();
  assert.equal(receipt.recipient_type, 'approved_recipient');
  assert.equal(receipt.recipient_id, id);
  assert.equal((await (await send('/email/send', message)).json()).message_id, receipt.message_id);
  const client = new Client({ name: 'approved-mail', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(directMcpResource()), {
    requestInit: { headers: { Authorization: 'Bearer ' + key.secret } },
    fetch: async (input, init) => f.app.fetch(new Request(input, init)),
  }));
  try {
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(),
      ['get_agent_profile', 'get_delivery_status', 'list_approved_recipients', 'send_email_to_approved_recipient']);
    const replay = await client.callTool({ name: 'send_email_to_approved_recipient', arguments: message });
    assert.equal((replay.structuredContent as { message_id: string }).message_id, receipt.message_id);
  } finally { await client.close(); }
  const second = await f.grant(id);
  assert.equal((await second.send('/email/send', message)).status, 409);
  assert.equal((await second.send(receipt.status_url.slice(3))).status, 404);
  await f.worker.run({ kind: 'outbox', id: receipt.message_id });
  assert.equal(f.jobs.length, 1);
  await f.worker.run(f.jobs[0]);
  assert.deepEqual(f.messages.map(m => m.to), [email, 'another@example.test', email]);
  assert.match(f.messages.at(-1)!.text, /For one reader/);
  assert.equal((await send(receipt.status_url.slice(3))).status, 200);
});

test('revocation, suppression and unsubscribing before delivery prevent mail, including pending jobs', async t => {
  const f = await fixture(); t.after(() => f.store.close());
  const email = 'pause@example.test';
  const { channel, recipient, accept } = await f.invite(email, 'Pause');
  const sub = await accept();
  const { send } = await f.grant(channel.id);
  const message = { subject: 'Stop me', content: 'Cancelled.', recipient_id: channel.id };
  const receipt = await (await send('/email/send', message)).json();
  await f.worker.run({ kind: 'outbox', id: receipt.message_id });
  assert.equal((await send('/email/recipients/current', undefined, 'DELETE')).status, 204);
  await f.worker.run(f.jobs.shift()!);
  assert.equal((await send('/me')).status, 401);
  const next = await f.grant(channel.id);
  const blocked = await (await next.send('/email/send', message)).json();
  await f.store.write([{ put: { pk: 'suppressed:' + hash(email), sk: 'meta' } }]);
  assert.equal((await next.send('/email/send', message)).status, 409);
  assert.deepEqual((await (await next.send('/email/recipients')).json()).items, []);
  await f.worker.run({ kind: 'outbox', id: blocked.message_id });
  await f.worker.run(f.jobs.shift()!);
  await f.store.write([{ del: { pk: 'suppressed:' + hash(email), sk: 'meta' } }]);
  const cancelled = await (await next.send('/email/send', message)).json();
  assert.equal((await recipient('/subscriptions/' + sub.id, undefined, 'DELETE')).status, 204);
  await f.worker.run({ kind: 'outbox', id: cancelled.message_id });
  assert.equal(f.jobs.length, 0);
  assert.equal((await (await next.send(cancelled.status_url.slice(3))).json()).status, 'suppressed');
  assert.equal((await next.send('/email/send', message)).status, 409);
  assert.equal((await recipient('/channels/' + channel.id + '/subscriptions', {})).status, 404);
  const renewed = await f.owner('/channels/' + channel.id + '/invitations', { email });
  assert.equal(renewed.status, 201);
  const token = new URLSearchParams(new URL((await renewed.json()).invite_url).hash.slice(1)).get('token');
  assert.equal((await recipient('/invitations/accept', { token, frequency: 'instant' })).status, 201);
  assert.equal((await next.send('/email/send', message)).status, 409);
  const fresh = await f.grant(channel.id);
  assert.equal((await fresh.send('/email/send', message)).status, 202);
  assert.equal(f.messages.length, 1);
});
