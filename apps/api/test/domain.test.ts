import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachments, deleteWorkspaceFiles } from '../src/attachments.js';
import { domain, errorResponse } from '../src/domain.js';
import { hash } from '../src/model.js';
import type { Env } from '../src/env.js';
import { LocalStore } from '../src/store.js';

export function fixture() {
  const store = new LocalStore(),
    app = new Hono<Env>();
  const users: Record<string, { id: string; email: string }> = Object.fromEntries(
    ['owner', 'alice', 'bob'].map((id) => [id, { id, email: id + '@example.test' }]),
  );
  app.use('*', async (c, next) => {
    c.set('store', store);
    c.set('user', users[c.req.header('test-user') ?? '']);
    c.set('requestId', 'test');
    await next();
  });
  app.onError(errorResponse);
  app.route('/', attachments);
  app.route('/', domain);
  async function req(
    path: string,
    method = 'GET',
    body?: unknown,
    user = 'owner',
    headers: Record<string, string> = {},
  ) {
    const resp = await app.request(path, {
      method,
      headers: { 'test-user': user, 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await resp.text();
    return { status: resp.status, data: text ? JSON.parse(text) : undefined };
  }
  return { store, req, app };
}
async function setup() {
  const f = fixture(),
    { req } = f;
  const user = (await req('/v1/me')).data;
  for (const u of ['alice', 'bob']) await req('/v1/me', 'GET', undefined, u);
  const ch = (await req('/v1/channels', 'POST', { name: 'Engineering' })).data;
  const agent = (await req('/v1/agents', 'POST', { name: 'Build agent', channel_ids: [ch.id] }))
    .data;
  const creds = (await req('/v1/agents/' + agent.id + '/credentials', 'POST', {})).data;
  const auth = { Authorization: 'Bearer ' + creds.secret };
  const post = async (fields: Record<string, unknown> = {}, headers = auth) =>
    req('/v1/posts', 'POST', { channel: ch.id, title: 'Build complete', ...fields }, '', headers);
  return { ...f, user, ch, agent, creds, auth, post };
}
test('workspace membership, personal provisioning and explicit private access', async () => {
  const { req, ch, user } = await setup();
  assert.equal(user.workspaces.length, 1);
  assert.equal((await req('/v1/channels/' + ch.id, 'GET', undefined, 'alice')).status, 404);
  const ws = (await req('/v1/workspaces', 'POST', { name: 'Agency' })).data;
  const result = await req('/v1/workspaces/' + ws.id + '/members', 'POST', {
    email: 'alice@example.test',
    role: 'viewer',
  });
  assert.equal(result.status, 201);
  const wh = { 'X-Workspace-Id': ws.id };
  assert.equal(
    (await req('/v1/channels', 'POST', { name: 'Client reports' }, 'alice', wh)).status,
    403,
  );
  const priv = (await req('/v1/channels', 'POST', { name: 'Client reports' }, 'owner', wh)).data;
  assert.equal((await req('/v1/channels/' + priv.id, 'GET', undefined, 'alice')).status, 404);
  assert.equal((await req('/v1/channels', 'GET', undefined, 'bob', wh)).status, 404);
  assert.equal((await req('/v1/workspaces', 'GET', undefined, 'alice')).data.items.length, 2);
});
test('publishing, outbox, idempotency, schema validation, rotation and cross-tenant denial', async () => {
  const { post, req, creds, agent, ch, store, auth } = await setup();
  const body = {
    channel: ch.slug,
    type: 'report',
    content: '### Completed',
    blocks: [{ type: 'metric', label: 'Tests', value: 12 }],
    idempotency_key: 'fixture',
  };
  const [p1, p2] = await Promise.all([post(body), post(body)]);
  assert.deepEqual([p1.status, p2.status].sort(), [200, 201]);
  assert.equal(p1.data.id, p2.data.id);
  assert.equal((await store.query('outbox')).items.length, 1);
  assert.equal((await post({ ...body, title: 'Different' })).status, 409);
  assert.equal((await post({ priority: 'unknown' })).status, 400);
  assert.equal((await post({ attachments: ['unknown'] })).status, 400);
  const other = (await req('/v1/channels', 'POST', { name: 'Other' }, 'alice')).data;
  assert.equal((await post({ channel: other.id })).status, 404);
  assert.equal((await req('/v1/channels/' + other.id, 'GET', undefined, '', auth)).status, 404);
  assert.equal(
    (await req('/v1/channels/' + ch.id + '/subscribers', 'GET', undefined, '', auth)).status,
    403,
  );
  const readonly = (
    await req('/v1/agents/' + agent.id + '/credentials', 'POST', { scopes: ['read', 'read'] })
  ).data;
  assert.deepEqual(readonly.scopes, ['read']);
  assert.equal((await post({}, { Authorization: 'Bearer ' + readonly.secret })).status, 403);
  assert.equal(
    (await req('/v1/agents/' + agent.id + '/credentials/' + creds.id, 'DELETE')).status,
    204,
  );
  assert.equal((await post()).status, 401);
  const listed = await req('/v1/agents/' + agent.id + '/credentials');
  assert.doesNotMatch(JSON.stringify(listed.data), /credential_hash|af_/);
  assert.deepEqual(listed.data.items.find((item: { id: string }) => item.id === readonly.id)?.scopes, ['read']);
  await req('/v1/agents/' + agent.id, 'DELETE');
  assert.equal(
    (await req('/v1/me', 'GET', undefined, '', { Authorization: 'Bearer ' + readonly.secret }))
      .status,
    401,
  );
});
test('concurrent channel invitations enqueue and charge once per recipient until expiry', async (t) => {
  const { req, ch, store } = await setup();
  t.after(() => store.close());
  const invite = (channel: string, email: string) => req('/v1/channels/' + channel + '/invitations', 'POST', { email });
  const email = 'alice@example.test';
  const results = await Promise.all([invite(ch.id, email.toUpperCase()), invite(ch.id, email)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 201]);
  assert.equal(results[0].data.id, results[1].data.id);
  const duplicate = results.find(r => r.status === 200)!;
  assert.equal(duplicate.data.invite_url, undefined);
  assert.equal(duplicate.data.token_hash, undefined);
  assert.equal((await store.query('outbox', { prefix:'invite:' })).items.length, 1);
  assert.equal((await store.query('workspace:' + ch.workspace_id, { prefix:'invite-quota:' })).items[0].count, 1);
  const other = (await req('/v1/channels', 'POST', { name:'Other' })).data;
  assert.equal((await invite(other.id, email)).status, 201);
  assert.equal((await invite(ch.id, 'bob@example.test')).status, 201);
  const marker = (await store.query('channel:' + ch.id, { prefix:'invite-recipient:' })).items.find(r => r.id === duplicate.data.id)!;
  await store.write([{ put:{ ...marker, ttl:Math.floor(Date.now()/1000) - 1 }, if:marker.rev }]);
  const fresh = await invite(ch.id, email);
  assert.equal(fresh.status, 201);
  assert.notEqual(fresh.data.id, duplicate.data.id);
});

test('retrying an unexpired pre-upgrade invite backfills the channel marker without sending or charging', async (t) => {
  const { req, ch, store } = await setup();
  t.after(() => store.close());
  const email = 'alice@example.test', id = 'legacy-pending', channelPk = 'channel:' + ch.id;
  const ttl = Math.floor(Date.now() / 1000) + 86400, created_at = new Date().toISOString();
  const budgetKey = 'invite-quota:' + created_at.slice(0, 7), workspacePk = 'workspace:' + ch.workspace_id;
  await store.write([
    { put:{ pk:'invited-email:' + hash(email), sk:'meta', ttl } },
    { put:{ pk:workspacePk, sk:budgetKey, count:1, ttl } },
    { put:{ pk:channelPk, sk:'invite:' + id, id, email, ttl, created_at, status:'pending',
      workspace_id:ch.workspace_id, channel_id:ch.id, expires_at:new Date(ttl * 1000).toISOString(), token_hash:hash('old-token') } },
    ...Array.from({ length:50 }, (_, i) => ({ put:{ pk:channelPk, sk:'invite:' + i, email:'other@example.test', ttl } })),
  ]);
  const invite = (channel: string) => req('/v1/channels/' + channel + '/invitations', 'POST', { email });
  const other = (await req('/v1/channels', 'POST', { name:'New channel' })).data;
  assert.equal((await invite(other.id)).status, 201);
  const retries = await Promise.all([invite(ch.id), invite(ch.id)]);
  for (const response of retries) {
    assert.equal(response.status, 200);
    assert.equal(response.data.id, id);
    assert.equal(response.data.token_hash, undefined);
    assert.equal(response.data.invite_url, undefined);
  }
  assert.equal((await store.get(channelPk, 'invite-recipient:' + hash(email)))?.id, id);
  assert.equal((await store.query('outbox', { prefix:'invite:' })).items.length, 1);
  assert.equal((await store.get(workspacePk, budgetKey))?.count, 2);
});

test('invitations, subscription preferences, private replies, state and unsubscribe', async () => {
  const { req, ch, post, auth } = await setup();
  const invite = (
    await req('/v1/channels/' + ch.id + '/invitations', 'POST', { email: 'alice@example.test' })
  ).data;
  const token = new URLSearchParams(new URL(invite.invite_url).hash.slice(1)).get('token');
  assert.equal((await req('/v1/invitations/accept', 'POST', { token }, 'bob')).status, 404);
  const sub = await req(
    '/v1/invitations/accept',
    'POST',
    { token, frequency: 'daily', timezone: 'America/New_York' },
    'alice',
  );
  assert.equal(sub.status, 201);
  assert.equal(sub.data.frequency, 'daily');
  assert.equal((await req('/v1/invitations/accept', 'POST', { token }, 'alice')).status, 404);
  const published = await post({ priority: 'urgent' }),
    id = published.data.id;
  const reply = (
    await req(
      '/v1/posts/' + id + '/replies',
      'POST',
      { message: 'Please verify on mobile.' },
      'alice',
    )
  ).data;
  assert.equal((await req('/v1/posts/' + id + '/replies', 'GET', undefined, 'bob')).status, 404);
  const replies = await req('/v1/posts/' + id + '/replies', 'GET', undefined, '', auth);
  assert.equal(replies.data.items[0].id, reply.id);
  const ack = await req(
    '/v1/posts/' + id + '/replies/' + reply.id + '/acknowledge',
    'POST',
    {},
    '',
    auth,
  );
  assert.ok(ack.data.acknowledged_at);
  assert.equal(
    (await req('/v1/posts/' + id + '/state', 'POST', { read: true, saved: true }, 'alice')).status,
    200,
  );
  const feed = (
    await req('/v1/feed?priority=urgent&saved=true&q=complete', 'GET', undefined, 'alice')
  ).data;
  assert.equal(feed.items[0].id, id);
  assert.equal(feed.items[0].read, true);
  assert.equal(
    (await req('/v1/subscriptions/' + sub.data.id, 'DELETE', undefined, 'alice')).status,
    204,
  );
  assert.equal((await req('/v1/posts/' + id, 'GET', undefined, 'alice')).status, 404);
  assert.deepEqual((await req('/v1/feed', 'GET', undefined, 'alice')).data.items, []);
});
test('public and unlisted sharing, multiple agents, pagination and private transition', async () => {
  const { req, agent, ch, post } = await setup();
  const pub = (await req('/v1/channels', 'POST', { name: 'Newsletter', visibility: 'public' }))
    .data;
  await req('/v1/agents/' + agent.id, 'PATCH', { channel_ids: [ch.id, pub.id] });
  const a2 = (await req('/v1/agents', 'POST', { name: 'Another agent', channel_ids: [pub.id] }))
    .data;
  const a2key = (await req('/v1/agents/' + a2.id + '/credentials', 'POST', {})).data;
  const p = await post({ channel: pub.id, metadata: { private_tag: 'sensitive' } });
  await post(
    { channel: pub.id, title: 'Another post' },
    { Authorization: 'Bearer ' + a2key.secret },
  );
  const listing = await req('/v1/public/' + pub.share_id + '/posts?limit=1', 'GET', undefined, '');
  assert.equal(listing.data.items.length, 1);
  assert.ok(listing.data.next_cursor);
  const next = await req(
    '/v1/public/' + pub.share_id + '/posts?limit=1&cursor=' + listing.data.next_cursor,
    'GET',
    undefined,
    '',
  );
  assert.equal(next.data.items.length, 1);
  assert.notEqual(listing.data.items[0].id, next.data.items[0].id);
  assert.doesNotMatch(JSON.stringify(next), /private_tag/);
  assert.equal(
    (await req('/v1/channels/' + pub.id + '/subscriptions', 'POST', { frequency: 'none' }, 'alice'))
      .status,
    201,
  );
  const changed = (await req('/v1/channels/' + pub.id, 'PATCH', { visibility: 'unlisted' })).data;
  assert.equal((await req('/v1/public/' + pub.share_id, 'GET', undefined, '')).status, 404);
  assert.equal((await req('/v1/posts/' + p.data.id, 'GET', undefined, '')).status, 404);
  assert.equal(
    (await req('/v1/posts/' + p.data.id + '?share_id=' + changed.share_id, 'GET', undefined, ''))
      .status,
    200,
  );
  await req('/v1/channels/' + pub.id, 'PATCH', { visibility: 'private' });
  assert.equal(
    (await req('/v1/public/' + changed.share_id + '/posts', 'GET', undefined, '')).status,
    404,
  );
  assert.equal(
    (await req('/v1/posts/' + p.data.id + '?share_id=' + changed.share_id, 'GET', undefined, ''))
      .status,
    404,
  );
});
test('entitlements and publishing rate limits', async () => {
  const { req, post, ch, store, user } = await setup();
  const ws = await store.get('workspace:' + user.workspace_id, 'meta');
  await store.write([
    { put: { ...ws!, limits: { ...ws!.limits, monthly_posts: 1, subscribers: 0 } } },
  ]);
  assert.equal((await post()).status, 201);
  assert.equal((await post()).status, 429);
  assert.equal((await req('/v1/channels/' + ch.id + '/subscriptions', 'POST', {})).status, 429);
  const old = process.env.AGENT_POSTS_PER_MINUTE;
  try {
    process.env.AGENT_POSTS_PER_MINUTE = '0';
    const { post: p } = await setup();
    assert.equal((await p()).status, 429);
  } finally {
    if (old === undefined) delete process.env.AGENT_POSTS_PER_MINUTE;
    else process.env.AGENT_POSTS_PER_MINUTE = old;
  }
});
test('workspace export and deletion preserve other workspaces and revoke access', async () => {
  const { req, ch, post, auth, user, store } = await setup();
  const published = await post({ title: 'Sensitive report' });
  const records = await req('/v1/workspaces/' + user.workspace_id + '/export?limit=100');
  assert.ok(JSON.stringify(records).includes('Sensitive report'));
  assert.doesNotMatch(JSON.stringify(records), /credential_hash/);
  assert.equal(
    (await req('/v1/workspaces/' + user.workspace_id + '/export', 'GET', undefined, 'alice'))
      .status,
    404,
  );
  const ws = (await req('/v1/workspaces', 'POST', { name: 'Separate workspace' })).data;
  assert.equal((await req('/v1/workspaces/' + ws.id, 'DELETE', { confirm: ws.id })).status, 204);
  assert.equal(
    (await req('/v1/posts/' + published.data.id, 'GET', undefined, '', auth)).status,
    200,
  );
  const account = await req('/v1/me', 'DELETE', { confirm: 'owner@example.test' });
  assert.equal(account.status, 204);
  assert.equal(await store.get('channel:' + ch.id, 'meta'), undefined);
  assert.equal(await store.get('post:' + published.data.id, 'meta'), undefined);
  assert.equal((await req('/v1/me', 'GET', undefined, '', auth)).status, 401);
  assert.equal((await req('/v1/me', 'GET', undefined, 'alice')).status, 200);
});
test('verified personal email needs no destination, raw address, or prior channel setup', async () => {
  const { req, user } = await setup();
  const inbox = await req('/v1/channels/' + user.personal_channel_id);
  assert.equal(inbox.data.name, 'Personal inbox');
  assert.equal(inbox.data.slug, 'inbox');
  assert.equal(inbox.data.visibility, 'private');
  assert.equal(inbox.data.subscription.frequency, 'instant');
  assert.equal(inbox.data.subscription.email, user.email);
  const agent = (await req('/v1/agents', 'POST', { name: 'Email only' })).data;
  assert.deepEqual(agent.channel_ids, [user.personal_channel_id]);
  const key = (await req('/v1/agents/' + agent.id + '/credentials', 'POST', {})).data.secret;
  const headers = { Authorization: 'Bearer ' + key },
    args = {
      subject: 'Finished',
      content: 'Ready to review',
      format: 'text',
      blocks: [{ type: 'metric', label: 'Passed', value: 42 }],
      idempotency_key: 'one',
    };
  const sent = await req('/v1/email/send', 'POST', args, '', headers);
  assert.equal(sent.status, 202);
  assert.equal(sent.data.recipient_type, 'verified_account');
  assert.equal(sent.data.status, 'queued');
  const published = (await req('/v1/posts/' + sent.data.post_id, 'GET', undefined, '', headers)).data;
  assert.deepEqual(published.blocks, args.blocks);
  assert.equal(published.content_format, 'text');
  assert.equal((await req('/v1/email/send', 'POST', { ...args, blocks: [{ type: 'html', value: '<b>x</b>' }] }, '', headers)).status, 400);
  assert.equal(
    (await req('/v1/email/send', 'POST', args, '', headers)).data.message_id,
    sent.data.message_id,
  );
  assert.equal(
    (await req('/v1/email/send', 'POST', { ...args, to: 'bob@example.test' }, '', headers)).status,
    400,
  );
  assert.equal(
    (await req(sent.data.status_url, 'GET', undefined, '', headers)).data.provider_confirmation,
    false,
  );
  assert.equal((await req(sent.data.status_url, 'GET', undefined, 'bob')).status, 404);
  assert.equal(
    (await req('/v1/agents', 'POST', { name: 'No channel', channel_ids: [] })).data.channel_ids
      .length,
    0,
  );
  assert.equal(
    (
      await req('/v1/channels/' + user.personal_channel_id + '/invitations', 'POST', {
        email: 'bob@example.test',
      })
    ).status,
    400,
  );
  await req('/v1/channels/' + user.personal_channel_id + '/subscriptions', 'POST', {
    frequency: 'none',
  });
  assert.equal(
    (
      await req(
        '/v1/email/send',
        'POST',
        { subject: 'Disabled', content: 'Check prefs' },
        '',
        headers,
      )
    ).status,
    409,
  );
});
test('analytics pages add up, count accepted and rejected publishes, and exclude private contents', async () => {
  const { req, post } = await setup(),
    original = process.env.PLATFORM_ADMIN_EMAILS;
  try {
    process.env.PLATFORM_ADMIN_EMAILS = 'owner@example.test';
    const body = { idempotency_key: 'report', title: 'Contains a private report' };
    await post(body);
    await post(body);
    await post({ priority: 'invalid' });
    const counts: Record<string, number> = {};
    let cursor: string | null = null,
      requests = 0;
    do {
      const r = await req('/v1/admin/analytics?limit=1' + (cursor ? '&cursor=' + cursor : ''));
      assert.equal(r.status, 200);
      assert.doesNotMatch(JSON.stringify(r.data), /private report|owner@example/);
      for (const [k, v] of Object.entries(r.data))
        if (typeof v === 'number') counts[k] = (counts[k] ?? 0) + v;
      cursor = r.data.next_cursor;
      requests++;
      assert.ok(requests < 100);
    } while (cursor);
    assert.ok(requests > 1);
    assert.equal(counts.registered_users, 3);
    assert.equal(counts.publish_successes, 2);
    assert.equal(counts.publish_errors, 1);
    assert.equal(counts.posts_published, 1);
    assert.equal(counts.pending_distribution_events, 1);
    assert.equal(counts.connected_agents, 1);
    assert.equal(counts.channels_created, 4);
    assert.equal((await req('/v1/admin/analytics', 'GET', undefined, 'alice')).status, 403);
  } finally {
    if (original === undefined) delete process.env.PLATFORM_ADMIN_EMAILS;
    else process.env.PLATFORM_ADMIN_EMAILS = original;
  }
});
test('deleting a personal workspace leaves its verified owner with a new empty private inbox', async () => {
  const { req, user, ch } = await setup();
  assert.equal(
    (await req('/v1/workspaces/' + user.workspace_id, 'DELETE', { confirm: user.workspace_id }))
      .status,
    204,
  );
  const current = (await req('/v1/me')).data;
  assert.notEqual(current.workspace_id, user.workspace_id);
  assert.notEqual(current.personal_channel_id, user.personal_channel_id);
  assert.equal((await req('/v1/channels/' + ch.id)).status, 404);
  assert.deepEqual((await req('/v1/feed')).data.items, []);
});
test('public file access follows post references and a stale pending index cannot erase a completed file', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'agentpublish-files-')),
    original = process.env.LOCAL_FILE_DIR;
  process.env.LOCAL_FILE_DIR = temp;
  try {
    const { req, app, store, agent, auth, user } = await setup();
    const ch = (
      await req('/v1/channels', 'POST', { name: 'Public downloads', visibility: 'public' })
    ).data;
    await req('/v1/agents/' + agent.id, 'PATCH', { channel_ids: [ch.id] });
    const bytes = Buffer.from('{"result":"passed"}');
    const descriptor = {
      channel: ch.id,
      name: 'result.json',
      content_type: 'application/json',
      size: bytes.length,
    };
    const upload = (await req('/v1/attachments/upload', 'POST', descriptor, '', auth)).data;
    assert.equal(
      (await app.request(upload.upload.url, { method: 'PUT', body: bytes, headers: auth })).status,
      200,
    );
    assert.equal((await req(upload.complete_url, 'POST', {}, '', auth)).status, 200);
    const download = '/v1/attachments/' + upload.id + '/download';
    assert.equal((await app.request(download)).status, 404);
    const record = await store.get('attachment:' + upload.id, 'meta');
    await store.write([
      { put: { pk: 'files:' + user.workspace_id + ':pending', sk: '0#stale', id: upload.id } },
    ]);
    assert.equal((await req('/v1/attachments/upload', 'POST', descriptor, '', auth)).status, 201);
    assert.equal((await store.get(record!.pk, 'meta'))!.status, 'ready');
    const post = await req(
      '/v1/posts',
      'POST',
      {
        channel: ch.id,
        title: 'Report',
        blocks: [{ type: 'attachment', attachment_id: upload.id }],
      },
      '',
      auth,
    );
    assert.equal(post.status, 201);
    assert.equal(await (await app.request(download)).text(), bytes.toString());
    assert.equal(
      (await req('/v1/posts/' + post.data.id, 'PATCH', { blocks: [] }, '', auth)).status,
      200,
    );
    assert.equal((await app.request(download)).status, 404);
    const newest = (await store.get(record!.pk, 'meta'))!;
    await store.write([
      { put: { ...newest, status: 'pending', lease_until: Date.now() + 120000 } },
    ]);
    await assert.rejects(
      () => deleteWorkspaceFiles(store, user.workspace_id),
      (e: any) => e.code === 'upload_in_progress',
    );
    assert.ok(await store.get(newest.pk, 'meta'));
    await store.write([{ put: { ...newest, lease_until: 0 } }]);
    await deleteWorkspaceFiles(store, user.workspace_id);
    assert.equal(await store.get(newest.pk, 'meta'), undefined);
  } finally {
    if (original === undefined) delete process.env.LOCAL_FILE_DIR;
    else process.env.LOCAL_FILE_DIR = original;
    await rm(temp, { recursive: true, force: true });
  }
});
