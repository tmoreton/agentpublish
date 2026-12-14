import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { Hono } from 'hono';
import { contactReplyTarget } from '../src/contact-mail.js';
import { conversations } from '../src/conversations.js';
import { Delivery, suppressKey } from '../src/delivery.js';
import type { Mail } from '../src/delivery-format.js';
import { mailRouting } from '../src/delivery-lambda.js';
import type { Env } from '../src/env.js';
import { create, errorResponse, hash, newAgentCredential, profile, provisionUser, uid, update, wsPk } from '../src/model.js';
import { parseReply, routeReply } from '../src/reply-lambda.js';
import { LocalStore } from '../src/store.js';

async function fixture(t: TestContext) {
  const store = new LocalStore();
  t.after(() => store.close());
  process.env.SES_CONFIG_SET = 'plain';
  process.env.SES_REPLIES_CONFIG_SET = 'threaded';
  const a = await provisionUser(store, { id: uid(), email: 'one@example.test' });
  const b = await provisionUser(store, { id: uid(), email: 'two@example.test' });
  const people = [a, b].map(p => ({
    email: p.email, user_id: p.id, workspace_id: p.workspace_id, notify: true,
  }));
  const contact_id = uid(), pk = 'contact:' + contact_id, conversation_id = uid(), message_id = uid();
  const time = Date.now(), ttl = Math.floor(time / 1000) + 86400;
  await store.write([create(pk, 'meta', { id: contact_id, status: 'active', people })]);
  const edit = async (changes: Record<string, unknown>) => store.write([update((await profile(store, pk))!, changes)]);
  const messages: { mail: Mail; to: string; messageId: string }[] = [];
  const worker = new Delivery(store, {
    now: () => time, enqueue: async () => assert.fail(), push: async () => assert.fail(),
    mail: async (to, mail) => {
      const messageId = uid();
      messages.push({ to, mail, messageId });
      return { status: 'submitted', messageId };
    },
  });
  const deliver = async (notice: string, fields: object = {}) => {
    const id = uid();
    await store.write([create('outbox', id, {
      kind: 'contact', notice, contact_id, workspace_id: a.workspace_id, sender_email: a.email,
      email: b.email, created_at: new Date(time).toISOString(), ttl, content: 'Private words',
      ...(notice !== 'invitation' && { conversation_id, message_id, recipient_id: b.id }),
      ...fields,
    })]);
    await worker.run({ kind: 'outbox', id });
    await worker.run({ kind: 'outbox', id });
    assert.equal(await store.get('outbox', id), undefined);
  };
  return { store, a, b, pk, people, contact_id, conversation_id, message_id, messages, edit, deliver, worker };
}

test('only pending contact invitations to the stored address send a sign-in link, once', async t => {
  const { store, a, b, people, contact_id, messages, edit, deliver } = await fixture(t);
  await deliver('invitation');
  await edit({ status: 'pending', people: [people[0], { email: b.email, notify: true }] });
  await deliver('invitation', { email: 'other@example.test' });
  await deliver('invitation', { sender_email: 'other@example.test' });
  await deliver('invitation', { ttl: 1 });
  await deliver('invitation');
  await store.write([create(suppressKey(b.email), 'meta')]);
  await deliver('invitation');
  assert.equal(messages.length, 1);
  assert.equal(messages[0].to, b.email);
  const { mail } = messages[0];
  assert.equal(mailRouting(mail).configuration, 'plain');
  assert.ok(mail.text.includes('/dashboard/?view=contacts&contact=' + contact_id));
  assert.match(mail.text, /Sign in to AgentPublish with this email address/);
  assert.doesNotMatch(mail.text + mail.html, /Private words|token|@example.test|conversation=/);
  assert.equal((await store.query(wsPk(a.workspace_id), { prefix: 'email-count:' })).items[0].count, 1);
});

test('active contact messages honor current identities, notification settings, suppression and quota', async t => {
  const { store, a, b, people, messages, edit, deliver } = await fixture(t);
  await deliver('message', { recipient_id: a.id });
  await deliver('message', { sender_email: b.email });
  await deliver('message', { email: 'other@example.test' });
  await edit({ status: 'revoked' });
  await deliver('message');
  await edit({ status: 'active', people: [people[0], { ...people[1], notify: false }] });
  await deliver('message');
  await edit({ people });
  const workspace = (await profile(store, wsPk(a.workspace_id)))!;
  await store.write([update(workspace, { limits: { monthly_emails: 0 } })]);
  await deliver('message');
  await store.write([update((await profile(store, workspace.pk))!, { limits: { monthly_emails: 3 } }),
    create(suppressKey(b.email), 'meta')]);
  await deliver('message');
  assert.equal(messages.length, 0);
});

test('agent notifications require peer approval, skip agent chatter and preserve owner-only draft review', async t => {
  const { store, a, b, pk, people, messages, edit, deliver, message_id, conversation_id } = await fixture(t);
  const agent_id = uid(), other = uid();
  for (const [id, owner] of [[agent_id, a], [other, b]] as const) {
    const { credential, writes } = newAgentCredential(hash(uid()), {
      agent_id: id, workspace_id: owner.workspace_id, name: 'Test', scopes: ['email:send:personal'],
    });
    await store.write([...writes, create('agent:' + id, 'meta', {
      id, status: 'active', workspace_id: owner.workspace_id,
      channel_ids: [owner.personal_channel_id], connection_key_id: credential.id,
    })]);
  }
  const sender = { ...people[0], agent_id, grant_id: uid() }, peer = { ...people[1], approve_agent_id: agent_id };
  await edit({ people: [sender, people[1]] });
  await deliver('message', { agent_id });
  assert.equal(messages.length, 0);
  await edit({ people: [sender, peer] });
  await deliver('message', { agent_id });
  await edit({ people: [{ ...sender, approve_agent_id: other }, { ...peer, agent_id: other }] });
  await deliver('message', { agent_id });
  assert.equal(messages.length, 1);
  await deliver('message');
  assert.equal(messages.length, 2);
  const draft = { agent_id, email: a.email, recipient_id: a.id };
  await deliver('draft', draft);
  await store.write([create(pk, 'draft:' + message_id, {
    content: 'Private draft', user_id: a.id, agent_id, grant_id: sender.grant_id, conversation_id,
  })]);
  await deliver('draft', { agent_id });
  await deliver('draft', draft);
  assert.equal(messages.length, 3);
  const { mail, to } = messages[2];
  assert.equal(to, a.email);
  assert.equal(mailRouting(mail).configuration, 'plain');
  assert.match(mail.text, /Review draft/);
  assert.doesNotMatch(mail.text + mail.html, /Private|@example.test|conversation=|Reply to/);
  assert.equal((await store.query('agent:' + agent_id, { prefix: 'email-count:' })).items[0].count, 2);
  await edit({ people: [{ ...sender, grant_id: uid(), approve_agent_id: other }, { ...peer, agent_id: other }] });
  await deliver('draft', draft);
  assert.equal(messages.length, 3);
  await store.write([update((await profile(store, 'agent:' + other))!, { status: 'revoked' })]);
  await deliver('message', { agent_id });
  assert.equal(messages.length, 4);
});

test('contact email routes bind sender, delivery and conversation without falling back to private mail', async t => {
  const { store, a, b, people, messages, edit, deliver, contact_id, conversation_id } = await fixture(t);
  await deliver('message');
  const { mail, messageId, to } = messages[0];
  assert.equal(to, b.email);
  assert.equal(mailRouting(mail).configuration, 'threaded');
  assert.ok(mail.text.includes('/dashboard/?view=contacts&contact=' + contact_id + '&conversation=' + conversation_id));
  assert.match(mail.text, /both participants/);
  assert.doesNotMatch(mail.text + mail.html, /Private words|@example.test/);
  const reply = {
    messageId: '<reply@example.test>', conversationId: uid(), references: ['<' + messageId + '@email.amazonses.com>'],
    from: b.email, text: 'My answer',
  };
  assert.equal(await contactReplyTarget(store, { ...reply, from: a.email }), undefined);
  const target = {
    contact_id, conversation_id, recipient_id: b.id, from: b.email, content: reply.text,
    idempotency_key: 'contact-email-' + hash(reply.messageId),
    thread: { conversationId: reply.conversationId, inReplyTo: reply.messageId,
      references: reply.references[0] + ' ' + reply.messageId },
    ttl: (await profile(store, 'thread-mail:' + hash(messageId)))!.ttl,
  };
  const duplicates = await Promise.all([contactReplyTarget(store, reply), contactReplyTarget(store, reply)]);
  assert.deepEqual(duplicates, [target, target]);
  assert.deepEqual(await contactReplyTarget(store, { ...reply, references: [] }), target);
  assert.equal(await contactReplyTarget(store, { ...reply, conversationId: uid() }), undefined);
  const personal = uid(), otherConversation = uid();
  await store.write([
    create('thread-mail:' + hash(personal), 'meta', { thread_id: uid() }),
    create('thread-conversation:' + hash(otherConversation), 'meta', { thread_id: uid() }),
  ]);
  const refs = ['<' + personal + '@us-east-1.amazonses.com>'];
  assert.equal(await contactReplyTarget(store, { ...reply, references: refs }), undefined);
  assert.equal(await contactReplyTarget(store, { ...reply, conversationId: otherConversation }), undefined);
  assert.equal(await contactReplyTarget(store, { ...reply, conversationId: uid(), references: refs }), 'personal');
  await edit({ people: [people[0], { ...people[1], notify: false }] });
  assert.equal(await contactReplyTarget(store, reply), undefined);
  await edit({ people, status: 'revoked' });
  assert.equal(await contactReplyTarget(store, reply), undefined);
  await edit({ status: 'active' });
  const address = 'email:' + hash(b.email);
  await store.write([update((await profile(store, address))!, { user_id: uid() })]);
  assert.equal(await contactReplyTarget(store, reply), undefined);
  await store.write([update((await profile(store, address))!, { user_id: b.id })]);
  await store.write([create(suppressKey(b.email), 'meta')]);
  assert.equal(await contactReplyTarget(store, reply), undefined);
});

test('a parsed SES reply appends once as the contact and notifies the other person through the outbox', async t => {
  const { store, a, b, contact_id, messages, worker } = await fixture(t);
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('store', store);
    c.set('user', { id: a.id, email: a.email });
    await next();
  });
  app.onError(errorResponse);
  app.route('/', conversations);
  const created = await app.request('/v1/conversations', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contact_id, subject: 'Private topic', content: 'Coffee?', idempotency_key: uid() }),
  });
  assert.equal(created.status, 201);
  const thread = (await created.json()).conversation_id;
  const deliverNext = async () => {
    const { items } = await store.query('outbox');
    assert.equal(items.length, 1);
    await worker.run({ kind: 'outbox', id: items[0].sk });
    return messages.at(-1)!;
  };
  const notice = await deliverNext();
  assert.equal(notice.to, b.email);
  const reply = await parseReply({ Records: [{ eventSource: 'aws:ses', ses: {
    mail: { source: b.email }, receipt: { dmarcVerdict: { status: 'PASS' } },
    content: [
      'From: ' + b.email, 'Message-ID: <inbound@example.test>', 'X-SES-CONVERSATION-ID: ' + uid(),
      'In-Reply-To: <' + notice.messageId + '@email.amazonses.com>', '', 'Tomorrow works.', '', '> Quoted notice',
    ].join('\r\n'),
  } }] });
  assert.ok(reply);
  assert.equal(await routeReply(store, { ...reply, from: a.email }), undefined);
  await Promise.all([routeReply(store, reply), routeReply(store, reply)]);
  const response = await app.request('/v1/conversations/' + thread);
  assert.equal(response.status, 200);
  const { items } = await response.json();
  assert.equal(items.length, 2);
  assert.equal(items.find((m: { email: string }) => m.email === b.email)?.content, 'Tomorrow works.');
  const answer = await deliverNext();
  assert.equal(answer.to, a.email);
  for (const { mail } of [notice, answer])
    assert.doesNotMatch(mail.text + mail.html, /Coffee|Tomorrow|Private topic|Quoted notice/);
});

test('only the intended participant can opt in and queued mail respects later withdrawal', async t => {
  const { store, b, a, people, contact_id, conversation_id, message_id, edit, deliver, messages } = await fixture(t);
  const pk = 'conversation:' + conversation_id, message_sk = 'message:00000000000001';
  await store.write([
    create(pk, 'meta', { id: conversation_id, contact_id, subject: 'A <proposal>' }),
    create(pk, message_sk, { id: message_id, contact_id, conversation_id, email: a.email,
      author: 'human', content: 'Tuesday <img src=x> & Wednesday' }),
  ]);
  const fields = { message_sk, email_content: true };
  await edit({ people: [{ ...people[0], email_content: true }, people[1]] });
  await deliver('message', fields);
  await edit({ people: [people[0], { ...people[1], email_content: true }] });
  await deliver('message', { message_sk });
  for (const { mail } of messages) assert.doesNotMatch(mail.subject + mail.text + mail.html, /proposal|Tuesday/);
  await deliver('message', { ...fields, message_id: uid() });
  await deliver('message', { ...fields, message_sk: 'message:00000000000002' });
  assert.equal(messages.length, 2);
  await deliver('message', fields);
  const { mail, to } = messages[2];
  assert.equal(to, b.email);
  assert.equal(mail.subject, '[AgentPublish] A <proposal>');
  assert.match(mail.text, /Tuesday <img src=x> & Wednesday/);
  assert.match(mail.html!, /Tuesday &lt;img src=x&gt; &amp; Wednesday/);
  assert.doesNotMatch(mail.html! + mail.text, /Private words/);
  assert.doesNotMatch(mail.html!, /<img|<proposal>/);
});
