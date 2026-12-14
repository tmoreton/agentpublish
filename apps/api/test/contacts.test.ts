import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { Delivery } from '../src/delivery.js';
import type { Mail } from '../src/delivery-format.js';
import { mailRouting } from '../src/delivery-lambda.js';
import { routeReply } from '../src/reply-lambda.js';
import { createApp } from '../src/app.js';
import { hasSignupInvitation } from '../src/auth.js';
import { authenticateAgent, contactScope, create, hash, profile, uid, update } from '../src/model.js';
import { LocalStore, type Op } from '../src/store.js';

class StrictStore extends LocalStore {
  override async write(ops: Op[]) {
    const keys = ops.map(op => {
      const { pk, sk } = 'put' in op ? op.put : 'del' in op ? op.del : op.check;
      return JSON.stringify([pk, sk]);
    });
    assert.equal(new Set(keys).size, keys.length, 'A DynamoDB transaction can only address an item once');
    await super.write(ops);
  }
}
async function fixture(t: TestContext) {
  process.env.PUBLIC_SIGNUP = 'true';
  const store = new StrictStore(), app = createApp(store);
  t.after(() => store.close());
  const client = (headers = {}) => async (path: string, body?: object, method = body ? 'POST' : 'GET', status = 200) => {
    const response = await app.request('/v1' + path, {
      method, headers: { ...headers, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
    });
    const data = response.status === 204 ? {} : await response.json();
    assert.equal(response.status, status, method + ' ' + path + ' ' + (data.error?.code ?? ''));
    return data;
  };
  async function person(email: string) {
    const auth = async (step: string, data: object) => app.request('/auth/' + step, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, ...data }),
    });
    const start = await (await auth('start', {})).json();
    const login = await auth('verify', { challenge: start.challenge, code: start.dev_code });
    assert.equal(login.status, 200);
    const call = client({ Cookie: login.headers.get('set-cookie')!.split(';')[0] });
    const connect = async (name: string) => {
      const path = '/agent-connections';
      const request = await client()(path, { agent_name: name, email }, 'POST', 202);
      const event = await store.get('outbox', 'connection:' + request.request_id);
      await client()(path + '/approve', { verification_token: event!.verification_token });
      const { agent_id, api_key } = await client()(path + '/poll', { poll_token: request.poll_token });
      return { id: agent_id, key: api_key, call: client({ Authorization: 'Bearer ' + api_key }) };
    };
    return { email, call, connect };
  }
  const a = await person('person-a@example.test'), b = await person('person-b@example.test');
  const c = await person('other@example.test');
  const invite = async () => {
    const invitation = await a.call('/contacts', { email: b.email.toUpperCase() }, 'POST', 201);
    const path = '/contacts/' + invitation.id;
    return { id: invitation.id, path };
  };
  const accepted = async () => {
    const contact = await invite();
    await b.call(contact.path + '/accept', {});
    return contact;
  };
  return { a, b, c, store, invite, accepted, client };
}

const preferences = (agent_id: string | null, approve_agent_id: string | null, auto_send = false) =>
  ({ agent_id, approve_agent_id, auto_send, notify: true });
const newMessage = (contact_id: string) =>
  ({ contact_id, subject: 'Shared agenda', content: 'Can we meet?', idempotency_key: uid() });

test('invitations bind to the exact verified address, expire and can be declined or cancelled', async t => {
  const { a, b, c, store, invite, client } = await fixture(t);
  const unseen = 'new@example.test';
  const fresh = await a.call('/contacts', { email: unseen }, 'POST', 201);
  assert.equal(await hasSignupInvitation(store, unseen), true);
  await a.call('/contacts/' + fresh.id, {}, 'DELETE', 204);
  assert.equal(await hasSignupInvitation(store, unseen), false);
  await a.call('/contacts', { email: a.email }, 'POST', 400);
  const { id, path } = await invite();
  await client()('/contacts', undefined, 'GET', 401);
  assert.equal((await b.call('/contacts')).items[0].direction, 'incoming');
  assert.equal((await c.call('/contacts')).items.length, 0);
  await c.call(path + '/accept', {}, 'POST', 404);
  await a.call(path + '/accept', {}, 'POST', 404);
  await c.call(path, {}, 'DELETE', 404);
  await b.call('/contacts', { email: a.email }, 'POST', 409);
  await b.call('/conversations', newMessage(id), 'POST', 404);
  await b.call(path, {}, 'DELETE', 204);
  await b.call(path + '/accept', {}, 'POST', 404);
  const expired = await invite();
  const r = await profile(store, 'contact:' + expired.id);
  await store.write([update(r!, { ttl: 1 })]);
  await b.call(expired.path + '/accept', {}, 'POST', 404);
  assert.equal((await a.call('/contacts')).items.length, 0);
});

test('shared text and attribution are private, ordered, immutable and idempotent under concurrency', async t => {
  const { a, b, c, accepted } = await fixture(t);
  const { id, path } = await accepted();
  const start = newMessage(id);
  const sent = await a.call('/conversations', start, 'POST', 201);
  assert.deepEqual(await a.call('/conversations', start), sent);
  await a.call('/conversations', { ...start, content: 'changed' }, 'POST', 409);
  await c.call('/conversations', newMessage(id), 'POST', 404);
  const route = '/conversations/' + sent.conversation_id;
  await c.call(route, undefined, 'GET', 404);
  await c.call(route + '/messages', { content: 'oops', idempotency_key: uid() }, 'POST', 404);
  await b.call(route + '/messages', { author: 'agent', content: 'fake', idempotency_key: uid() }, 'POST', 400);
  await Promise.all(Array.from({ length: 6 }, (_, n) => b.call(route + '/messages',
    { content: 'item ' + n, idempotency_key: String(n) }, 'POST', 201)));
  const all = await b.call(route);
  assert.equal(all.items.length, 7);
  assert.equal(new Set(all.items.map((m: { id: string }) => m.id)).size, 7);
  assert.equal(all.items[0].author, 'human');
  assert.equal(all.items[0].email, a.email);
  assert.ok(all.items.slice(1).every((m: { email: string }) => m.email === b.email));
  assert.equal((await b.call(path + '/conversations')).items.length, 1);
  assert.equal((await a.call('/me/export?limit=100')).items.filter((v: any) => v.entity === 'shared_message').length, 7);
  await b.call(path, {}, 'DELETE', 204);
  await a.call(route, undefined, 'GET', 404);
  await b.call(route, undefined, 'GET', 404);
  await accepted();
  await a.call(route, undefined, 'GET', 404);
  assert.doesNotMatch(JSON.stringify(await a.call('/me/export?limit=100')), /Can we meet/);
});

test('two agents exchange six turns across topics, then require review. Drafts never leak and changed grants do not revive them', async t => {
  const { a, b, c, store, accepted } = await fixture(t);
  const { id, path } = await accepted();
  const aa = await a.connect('Codex'), bb = await b.connect('Claude'), third = await c.connect('Other');
  const settings = path + '/settings';
  const prefsA = preferences(aa.id, bb.id, true), prefsB = preferences(bb.id, aa.id, true);
  await aa.call('/contacts', undefined, 'GET', 403);
  await a.call(settings, preferences(third.id, null), 'PUT', 404);
  await a.call(settings, preferences(aa.id, third.id), 'PUT', 409);
  await a.call(settings, preferences(aa.id, null, true), 'PUT');
  await aa.call('/contacts', undefined, 'GET', 403);
  await b.call(settings, prefsB, 'PUT');
  await a.call(settings, prefsA, 'PUT');
  await aa.call(path, {}, 'DELETE', 403);
  await bb.call(settings, prefsB, 'PUT', 403);
  await bb.call('/contacts', { email: c.email }, 'POST', 403);
  const oauth = 'af_oat_' + uid();
  await store.write([create('OAUTH#TOKEN#' + hash(oauth), 'META', {
    credential_hash: hash(aa.key), expires_at: Date.now() + 60000,
  })]);
  assert.ok(!(await authenticateAgent(store, oauth)).key.scopes.includes(contactScope));
  const initial = await aa.call('/conversations', newMessage(id), 'POST', 201);
  const thread = '/conversations/' + initial.conversation_id;
  assert.equal(initial.status, 'sent');
  assert.equal((await bb.call('/messages')).items[0].agent_name, 'Codex');
  assert.equal((await aa.call('/messages')).items.length, 0);
  const ack = '/messages/' + initial.id + '/acknowledge';
  await aa.call(ack, {}, 'POST', 404);
  const receipt = await bb.call(ack, {});
  assert.deepEqual(await bb.call(ack, {}), receipt);
  for (let i = 1; i < 6; i++) {
    const msg = await (i % 2 ? bb : aa).call(thread + '/messages', {
      content: 'Turn ' + i, idempotency_key: uid(),
    }, 'POST', 201);
    assert.equal(msg.status, 'sent');
  }
  const draft = await aa.call('/conversations', newMessage(id), 'POST', 201);
  assert.equal(draft.status, 'pending_approval');
  assert.equal((await b.call(path + '/conversations')).items.length, 1);
  assert.equal((await b.call(path + '/drafts')).items.length, 0);
  await bb.call('/conversations/' + draft.conversation_id, undefined, 'GET', 404);
  const approve = path + '/drafts/' + draft.id + '/approve';
  await b.call(approve, {}, 'POST', 404);
  await aa.call(approve, {}, 'POST', 403);
  await a.call(approve, {});
  await a.call(approve, {}, 'POST', 404);
  assert.equal((await b.call(path + '/conversations')).items.length, 2);
  const pending = await aa.call(thread + '/drafts', { content: 'not shared', idempotency_key: uid() }, 'POST', 201);
  await b.call(settings, preferences(bb.id, null, true), 'PUT');
  await aa.call(thread, undefined, 'GET', 403);
  await b.call(settings, prefsB, 'PUT');
  assert.equal((await aa.call('/messages')).items.length, 0);
  assert.equal((await a.call(path + '/drafts')).items.length, 0);
  await a.call(path + '/drafts/' + pending.id + '/approve', {}, 'POST', 404);
  assert.equal((await aa.call(thread)).items.length, 6);
  const replacement = await a.connect('Replacement');
  await a.call(settings, preferences(replacement.id, bb.id), 'PUT');
  await aa.call(thread, undefined, 'GET', 403);
  await replacement.call(thread, undefined, 'GET', 403);
  assert.equal((await b.call('/contacts')).items[0].peer_agent_approved, false);
  await b.call(settings, preferences(bb.id, replacement.id, true), 'PUT');
  assert.equal((await replacement.call(thread)).items.length, 6);
  await a.call('/me', { confirm: a.email }, 'DELETE', 204);
  assert.equal((await b.call('/contacts')).items.length, 0);
  await bb.call(thread, undefined, 'GET', 403);
  assert.equal(await profile(store, 'conversation:' + initial.conversation_id), undefined);
  assert.equal(await profile(store, 'contact:' + id), undefined);
  assert.equal(await profile(store, 'user:' + (await b.call('/me')).id) !== undefined, true);
});

test('turning on automatic sending requires new OAuth consent and keeps the same contact grant', async t => {
  const { a, b, accepted, store } = await fixture(t);
  const { path } = await accepted();
  const agent = await a.connect('Author');
  await a.call(path + '/settings', preferences(agent.id, null), 'PUT');
  await b.call(path + '/settings', preferences(null, agent.id), 'PUT');
  const token = 'af_oat_' + uid();
  const { agent: author } = await authenticateAgent(store, agent.key);
  await store.write([create('OAUTH#TOKEN#' + hash(token), 'META', {
    credential_hash: hash(agent.key), expires_at: Date.now() + 60000, contact_epoch: author.contact_epoch,
  })]);
  assert.ok((await authenticateAgent(store, token)).key.scopes.includes(contactScope));
  await a.call(path + '/settings', preferences(agent.id, null, true), 'PUT');
  assert.ok(!(await authenticateAgent(store, token)).key.scopes.includes(contactScope));
  assert.equal((await agent.call('/contacts')).items.length, 1);
});

test('a deleting peer is removed from shared exports without hiding unrelated contacts', async t => {
  const { a, b, c, accepted, store } = await fixture(t);
  const first = await accepted();
  await a.call('/conversations', newMessage(first.id), 'POST', 201);
  const { id } = await a.call('/contacts', { email: c.email }, 'POST', 201);
  await c.call('/contacts/' + id + '/accept', {});
  const workspace = await profile(store, 'workspace:' + (await b.call('/me')).workspace_id);
  await store.write([update(workspace!, { status: 'deleting' })]);
  assert.deepEqual((await a.call('/contacts')).items.map((peer: {id: string}) => peer.id), [id]);
  assert.doesNotMatch(JSON.stringify(await a.call('/me/export?limit=100')), /Can we meet/);
});

test('one-step nominations still require each person to approve the other agent explicitly', async t => {
  const { a, b, c } = await fixture(t);
  const [aa, bb, other] = await Promise.all([a.connect('Planner'), b.connect('Assistant'), c.connect('Elsewhere')]);
  const invite = { email: b.email, agent_id: aa.id };
  await a.call('/contacts', { ...invite, agent_id: other.id }, 'POST', 404);
  const pending = await a.call('/contacts', invite, 'POST', 201);
  const path = '/contacts/' + pending.id;
  assert.equal((await b.call('/contacts')).items[0].peer_agent.id, aa.id);
  await aa.call('/contacts', undefined, 'GET', 403);
  await b.call(path + '/accept', { agent_id: aa.id }, 'POST', 404);
  await b.call(path + '/accept', { approve_agent_id: other.id }, 'POST', 409);
  await b.call(path + '/accept', { auto_send: true }, 'POST', 400);
  const active = await b.call(path + '/accept', { agent_id: bb.id, approve_agent_id: aa.id });
  assert.equal(active.peer_agent_approved, true);
  assert.equal(active.agent_approved, false);
  assert.equal((await aa.call('/contacts')).items[0].auto_send, false);
  await bb.call('/contacts', undefined, 'GET', 403);
  await a.call(path + '/settings', preferences(aa.id, bb.id), 'PUT');
  assert.equal((await bb.call('/contacts')).items.length, 1);
  await b.call(path, {}, 'DELETE', 204);
  const second = await a.call('/contacts', invite, 'POST', 201);
  await b.call('/contacts/' + second.id + '/accept', {});
  await aa.call('/contacts', undefined, 'GET', 403);
});

test('a contact replies twice by email, with a single threaded agent answer and atomic acknowledgement', async t => {
  const { store, a, b } = await fixture(t);
  process.env.SES_REPLIES_CONFIG_SET = 'threaded';
  const agent = await a.connect('Planning assistant');
  await a.call('/contacts', { email: b.email, auto_send: true }, 'POST', 400);
  const invite = await a.call('/contacts', {
    email: b.email, agent_id: agent.id, auto_send: true, notify: false,
  }, 'POST', 201);
  assert.equal(invite.email_content, false);
  const path = '/contacts/' + invite.id;
  await b.call(path + '/accept', { auto_send: true }, 'POST', 400);
  const approved = await b.call(path + '/accept', { approve_agent_id: agent.id, email_content: true });
  assert.equal(approved.email_content, true);
  assert.equal(approved.auto_send, false);
  const settings = await b.call(path + '/settings', preferences(null, agent.id), 'PUT');
  assert.equal(settings.email_content, true, 'a legacy settings client preserves the mailbox preference');
  const mail: { to: string; body: Mail; id: string }[] = [];
  const worker = new Delivery(store, {
    now: Date.now, enqueue: async () => assert.fail(), push: async () => assert.fail(),
    mail: async (to, body) => {
      const id = uid();
      mail.push({ to, body, id });
      return { status: 'submitted', messageId: id };
    },
  });
  const deliver = async (id: string) => {
    const sk = 'contact:message:' + id;
    const event = await store.get('outbox', sk);
    assert.ok(event?.message_sk && event.email_content && !event.content);
    await worker.run({ kind: 'outbox', id: sk });
    await worker.run({ kind: 'outbox', id: sk });
    return mail.at(-1)!;
  };
  const first = await agent.call('/conversations', newMessage(invite.id), 'POST', 201);
  assert.equal(first.status, 'sent');
  const opening = await deliver(first.id);
  assert.equal(opening.to, b.email);
  assert.match(opening.body.text, /Planning assistant on behalf of person-a@example.test/);
  assert.match(opening.body.text, /Can we meet/);
  const reference = (id: string) => '<' + id + '@email.amazonses.com>';
  const reply = { from: b.email, text: 'Tuesday?', messageId: '<first@example.test>', conversationId: uid(),
    references: ['<forged@other.example>', reference(opening.id)] };
  const in_reply_to = await routeReply(store, reply);
  assert.ok(in_reply_to);
  assert.equal(await routeReply(store, reply), undefined);
  const thread = '/conversations/' + first.conversation_id;
  const other = await agent.call('/conversations', newMessage(invite.id), 'POST', 201);
  const body = { in_reply_to, content: 'Yes, Tuesday works.', idempotency_key: uid() };
  await agent.call('/conversations/' + other.conversation_id + '/messages', body, 'POST', 404);
  await a.call(thread + '/messages', body, 'POST', 403);
  assert.equal((await agent.call('/messages')).items[0].id, in_reply_to);
  const answer = await agent.call(thread + '/messages', body, 'POST', 201);
  assert.deepEqual(await agent.call(thread + '/messages', body), answer);
  await agent.call(thread + '/messages', { ...body, idempotency_key: uid() }, 'POST', 409);
  await agent.call(thread + '/messages', { ...body, in_reply_to: uid() }, 'POST', 409);
  assert.deepEqual((await agent.call('/messages')).items, []);
  const followup = await deliver(answer.id);
  assert.equal(mail.length, 2);
  assert.equal(followup.to, b.email);
  assert.equal(followup.body.subject, 'Re: ' + opening.body.subject);
  assert.match(followup.body.text, /Yes, Tuesday works/);
  assert.deepEqual(mailRouting(followup.body).headers, [
    { Name: 'In-Reply-To', Value: reply.messageId },
    { Name: 'References', Value: reference(opening.id) + ' ' + reply.messageId },
    { Name: 'X-SES-CONVERSATION-ID', Value: reply.conversationId },
  ]);
  const second = { ...reply, messageId: '<second@example.test>', text: 'At nine?', references: [reference(followup.id)] };
  const unrelated = await deliver(other.id);
  assert.deepEqual(unrelated.body.thread, {});
  assert.equal(await routeReply(store, { ...second, references: [reference(unrelated.id)] }), undefined);
  // A fresh delivery extends a long-running thread beyond the first message's lifetime.
  const binding = await profile(store, 'thread-conversation:' + hash(reply.conversationId));
  await store.write([update(binding!, { ttl: Math.floor(Date.now() / 1000) + 30 })]);
  const pending = await routeReply(store, second);
  assert.ok((await profile(store, binding!.pk))!.ttl > Date.now() / 1000 + 3600);
  assert.equal(await routeReply(store, reply), undefined);
  assert.ok(pending);
  assert.equal(await routeReply(store, second), undefined);
  const history = await b.call(thread);
  assert.deepEqual(history.items.map((m: { content: string }) => m.content),
    ['Can we meet?', reply.text, body.content, second.text]);
  assert.doesNotMatch(JSON.stringify(history), /first@example|second@example|recipient_hash|mail:|agent_id|conversationId/);
  const draft = { in_reply_to: pending, content: 'I will check.', idempotency_key: uid() };
  const saved = await agent.call(thread + '/drafts', draft, 'POST', 201);
  assert.equal(saved.status, 'pending_approval');
  assert.deepEqual((await agent.call('/messages')).items, []);
  assert.deepEqual(await b.call(thread), history);
  await a.call(path + '/drafts/' + saved.id + '/approve', {});
  const last = await deliver(saved.id);
  assert.equal(last.body.thread?.inReplyTo, second.messageId);
  assert.equal(last.body.subject, followup.body.subject);
});
