import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { directMcpResource } from '../src/mcp-endpoints.js';
import { LocalStore } from '../src/store.js';

test('MCP contact tools respect mutual consent, draft review, retries and withdrawal', async t => {
  process.env.PUBLIC_SIGNUP = 'true';
  const store = new LocalStore(), app = createApp(store);
  t.after(() => store.close());
  const request = (headers: Record<string, string> = {}) =>
    async (path: string, body?: object, method = body ? 'POST' : 'GET') => {
      const response = await app.request('/v1' + path, {
        method, headers: { ...headers, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      const result = response.status === 204 ? {} : await response.json();
      assert.ok(response.ok, path + ' ' + (result.error?.code ?? response.status));
      return result;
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
  const email = 'owner@example.test', peerEmail = 'peer@example.test';
  const owner = await login(email), peer = await login(peerEmail), connect = request();
  const pending = await connect('/agent-connections', { email, agent_name: 'Review coordinator' });
  const invitation = await store.get('outbox', 'connection:' + pending.request_id);
  await connect('/agent-connections/approve', { verification_token: invitation!.verification_token });
  const { api_key, agent_id } = await connect('/agent-connections/poll', { poll_token: pending.poll_token });
  const client = new Client({ name: 'contact-test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(directMcpResource()), {
    requestInit: { headers: { Authorization: 'Bearer ' + api_key } },
    fetch: async (input, init) => app.fetch(new Request(input, init)),
  }));
  t.after(() => client.close());
  const tools = async () => (await client.listTools()).tools.map(tool => tool.name);
  const call = async (name: string, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result.content));
    return result.structuredContent as Record<string, any>;
  };
  assert.ok(!(await tools()).includes('list_contacts'));
  const { id: contact_id } = await owner('/contacts', { email: peerEmail });
  const path = '/contacts/' + contact_id;
  await peer(path + '/accept', {});
  const settings = { agent_id, approve_agent_id: null, notify: false, auto_send: false };
  await owner(path + '/settings', settings, 'PUT');
  assert.ok(!(await tools()).includes('send_message'));
  const accept = { ...settings, agent_id: null, approve_agent_id: agent_id };
  await peer(path + '/settings', accept, 'PUT');
  const registered = await tools();
  assert.ok(registered.includes('list_contacts'));
  assert.ok(!registered.includes('get_inbox'));
  assert.deepEqual((await call('list_contacts')).items, [{ id: contact_id, email: peerEmail, auto_send: false }]);
  const message = { contact_id, subject: 'Review', content: 'Can you meet Tuesday?', idempotency_key: 'review-1' };
  const proposal = await call('send_message', message);
  assert.equal(proposal.status, 'pending_approval');
  const rest = request({ Authorization: 'Bearer ' + api_key });
  assert.deepEqual(await rest('/conversations', message), proposal);
  assert.deepEqual((await peer(path + '/conversations')).items, []);
  await owner(path + '/drafts/' + proposal.id + '/approve', {});
  assert.deepEqual(await call('send_message', message), { ...proposal, status: 'sent' });
  const { conversation_id } = proposal;
  const response = await peer('/conversations/' + conversation_id + '/messages', {
    content: 'Morning works.', idempotency_key: 'peer-1',
  });
  const pendingMessages = await call('get_messages');
  assert.deepEqual(pendingMessages.items.map((item: { id: string }) => item.id), [response.id]);
  assert.equal(pendingMessages.items[0].email, peerEmail);
  const first = await call('get_conversation', { conversation_id, limit: 1 });
  assert.equal(first.items[0].content, message.content);
  assert.ok(first.next_cursor);
  const next = await call('get_conversation', { conversation_id, cursor: first.next_cursor, limit: 1 });
  assert.equal(next.items[0].content, 'Morning works.');
  const ack = await call('acknowledge_message', { message_id: response.id });
  assert.equal(ack.id, response.id);
  assert.deepEqual(await call('acknowledge_message', { message_id: response.id }), ack);
  assert.deepEqual((await call('get_messages')).items, []);
  await owner(path + '/settings', { ...settings, auto_send: true }, 'PUT');
  const args = { conversation_id, content: 'How about ten?', idempotency_key: 'draft-1' };
  const draft = await call('request_approval', args);
  assert.equal(draft.status, 'pending_approval');
  await owner(path + '/drafts/' + draft.id + '/reject', {});
  assert.deepEqual(await call('request_approval', args), { ...draft, status: 'rejected' });
  const incoming = await peer('/conversations/' + conversation_id + '/messages', {
    content: 'Any later?', idempotency_key: 'peer-2',
  });
  const answer = { conversation_id, content: 'How about eleven?', idempotency_key: 'answer-1', in_reply_to: incoming.id };
  const sent = await call('respond_to_message', answer);
  assert.equal(sent.status, 'sent');
  assert.deepEqual(await call('respond_to_message', answer), sent);
  assert.deepEqual((await call('get_messages')).items, []);
  assert.deepEqual((await peer('/conversations/' + conversation_id)).items.map((item: { content: string }) => item.content),
    [message.content, 'Morning works.', 'Any later?', answer.content]);
  await peer(path + '/settings', { ...accept, approve_agent_id: null }, 'PUT');
  const denied = await client.callTool({ name: 'get_conversation', arguments: { conversation_id } });
  assert.equal(denied.isError, true);
});
