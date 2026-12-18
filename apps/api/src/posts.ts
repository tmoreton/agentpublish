import { designInput, type Design } from './email-design.js';
import { renderReportContent } from './email-content.js';
import { checklistInput, checklistRoutes, type Checklist } from './checklists.js';
import { findParent, replySubject, threadReplyInput, threadWrites, threads, type Parent } from './email-threads.js';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Env } from './env.js';
import type { Store, Row, Op } from './store.js';
import { attachmentIds, attachmentReferences } from './attachment-validation.js';
import { sharedChannel } from './management.js';
import { suppressKey } from './delivery.js';
import { approvedDestination } from './approved-recipients.js';
import { personalDestination, readDeliveryStatus } from './delivery-receipts.js';
import {
  atomic,
  bearer,
  channelPk,
  clean,
  create,
  cursor,
  denied,
  envInt,
  fail,
  full,
  guard,
  hash,
  human,
  input,
  limit,
  membership,
  missing,
  now,
  page,
  postPk,
  profile,
  required,
  resolveChannel,
  scope,
  site,
  uid,
  update,
  userPk,
  wsPk,
  type Ctx,
} from './model.js';

const text = z.string().max(1000),
  label = z.string().trim().min(1).max(200),
  value = z.union([text, z.number()]);
const metric = z.strictObject({ label, value, change: text.optional() });
const link = z.strictObject({ label: label.optional(), url: z.httpUrl().max(2048) });
const chart = {
  label: label.optional(),
  labels: z.array(label).min(1).max(100),
  values: z.array(z.number()).min(1).max(100),
};
export const blocks = z
  .array(
    z.discriminatedUnion('type', [
      metric.extend({ type: z.literal('metric') }),
      z.strictObject({ type: z.literal('metric_group'), metrics: z.array(metric).min(1).max(24) }),
      z.strictObject({
        type: z.literal('table'),
        columns: z.array(label).min(1).max(24),
        rows: z.array(z.array(value).max(24)).max(200),
      }),
      z.strictObject({ type: z.literal('line_chart'), ...chart }),
      z.strictObject({ type: z.literal('bar_chart'), ...chart }),
      link.extend({ type: z.literal('link'), label }),
      z.strictObject({
        type: z.literal('attachment'),
        attachment_id: z.string().min(1).max(100),
        label: label.optional(),
      }),
    ]),
  )
  .max(32)
  .superRefine((items, ctx) => {
    for (const [i, block] of items.entries()) {
      if (
        (block.type === 'line_chart' || block.type === 'bar_chart') &&
        block.labels.length !== block.values.length
      )
        ctx.addIssue({ code: 'custom', path: [i], message: 'Each chart label needs a value.' });
      if (block.type === 'table' && block.rows.some((r) => r.length !== block.columns.length))
        ctx.addIssue({
          code: 'custom',
          path: [i],
          message: 'Table rows must match the column count.',
        });
    }
  });
const priority = z.enum(['normal', 'important', 'urgent']),
  postType = z.enum(['update', 'report', 'alert', 'question', 'result']);
export const changes = z
  .strictObject({
    title: z.string().trim().min(1).max(250),
    summary: z.string().max(2000),
    content: z.string().max(64000),
    blocks,
    content_format: z.enum(['markdown', 'text']),
    attachments: z.array(z.string().min(1).max(100)).max(20),
    links: z.array(link).max(40),
    metadata: z
      .record(z.string().max(100), z.union([text, z.number(), z.boolean(), z.null()]))
      .refine((m) => Object.keys(m).length <= 64),
    priority,
    type: postType,
  })
  .partial();
export const publishInput = changes.extend({
  channel: z.string().min(1).max(100),
  title: z.string().trim().min(1).max(250),
  idempotency_key: z.string().trim().min(1).max(200).optional(),
});
export const posts = new Hono<Env>();
posts.route('/', threads);
posts.route('/', checklistRoutes);
function publicPost(post: Row) {
  const { idempotency_key, metadata, approved_key_id, approved_consent_id, approved_subscription_id,
    approved_recipient_id, ...body } = clean(post);
  return body;
}
async function renderPost(c: Ctx, post: Row, internal = false, shareId?: string) {
  const user = c.get('user'),
    state = user && (await c.get('store').get(userPk(user.id), 'state:' + post.id));
  return {
    ...(internal ? clean(post) : publicPost(post)),
    read: !!state?.read,
    saved: !!state?.saved,
    url:
      site() + '/post/?id=' + post.id + (shareId ? '&share_id=' + encodeURIComponent(shareId) : ''),
  };
}
function sizeCheck(data: unknown) {
  if (Buffer.byteLength(JSON.stringify(data)) > 100_000)
    fail(413, 'post_too_large', 'Posts may contain up to 100 KB of data.');
}
async function emailDestination(store: Store, channel: Row, agent: Row, emailOnly = false): Promise<Op[]> {
  if (channel.purpose !== 'personal_inbox') {
    if (!channel.subscriber_count)
      fail(409, 'recipient_unavailable', 'Invite a verified subscriber before sending to this channel.');
    return [];
  }
  const sub = await store.get(channel.pk, 'sub:' + channel.owner_id);
  if (!sub || sub.status !== 'active' || sub.frequency === 'none')
    fail(409, 'recipient_unavailable', 'Email is turned off for this inbox. The owner can enable email delivery in Channels.');
  if (emailOnly && sub.frequency !== 'instant')
    fail(409, 'instant_delivery_required', 'Email-only reports require instant delivery.');
  if (agent.connection_key_id && (sub.subscriber_id !== channel.owner_id ||
      sub.email !== await personalDestination(store, agent.id, channel.owner_id)))
    fail(409, 'recipient_unavailable', 'This inbox no longer matches the approved recipient. Ask the owner to reconnect this agent.');
  const suppressionPk = suppressKey(sub.email);
  if (await profile(store, suppressionPk))
    fail(409, 'recipient_unavailable', 'Delivery to this address is paused after a bounce or complaint. The owner can contact support for help.');
  return [guard(sub), { check: { pk: suppressionPk, sk: 'meta' }, if: 'absent' }];
}
async function persistPost(c: Ctx, body: z.output<typeof publishInput> & { checklist?: Checklist; design?: Design; email_only?: boolean }, authorized?: Awaited<ReturnType<typeof resolveChannel>>, testSend = false, parent?: Parent) {
  const store = c.get('store');
  const { channel: ref, idempotency_key: bodyKey, ...bodyFields } = body;
  const fromHeader = c.req.header('Idempotency-Key');
  if (fromHeader && bodyKey && fromHeader !== bodyKey)
    fail(400, 'invalid_key', 'Use one idempotency key per request.');
  const idempotency_key = fromHeader ?? bodyKey;
  if (idempotency_key && idempotency_key.length > 200)
    fail(400, 'invalid_key', 'Idempotency key too long.');
  sizeCheck(body);
  if (body.email_only) {
    const rendered = renderReportContent({ pk: '', sk: '', ...bodyFields }, '');
    if (rendered.clipped || (body.checklist && rendered.text.length > 2048))
      fail(400, 'email_too_long', 'Shorten this report so the entire update fits in the email.');
  }
  const access = authorized ?? await resolveChannel(c, ref, 'publish'),
    { agent, channel, key } = access;
  if (!agent || !key) denied();
  const target = key.approved_recipients ? await approvedDestination(store, key, channel) : undefined;
  const created_at = now(),
    id = uid(),
    wk = wsPk(channel.workspace_id),
    sort = 'post:' + created_at + ':' + id;
  const fields = {
    type: 'update',
    priority: 'normal',
    summary: '',
    content: '',
    blocks: [],
    attachments: [],
    links: [],
    metadata: {},
    ...bodyFields,
    ...(testSend && { test: true }),
  };
  const post = {
    pk: postPk(id),
    sk: 'meta',
    ...fields,
    id,
    channel_id: channel.id,
    channel_name: channel.name,
    agent_id: agent.id,
    agent_name: agent.name,
    workspace_id: channel.workspace_id,
    created_at,
    idempotency_key,
    ...(agent.connection_key_id && { personal_recipient_id: channel.owner_id }),
    ...(parent && { private_email_reply: true }),
    ...(target && { approved_key_id: key.id, approved_recipient_id: target.sub.subscriber_id,
      approved_subscription_id: target.sub.id, approved_consent_id: target.sub.consent_id }),
  };
  const refData = { post_id: id, channel_id: channel.id, created_at, ...(authorized && { test: testSend }) };
  const ik = idempotency_key ? 'idempotency:' + hash(idempotency_key) : undefined;
  const fingerprint = hash(JSON.stringify(parent
    ? [channel.id, fields, parent.thread.thread_id, parent.reply.id]
    : target ? [channel.id, fields, key.id, target.sub.consent_id] : [channel.id, fields]));
  const outcome = await atomic(async () => {
    const [old, workspace, count, rate, agentCount] = await Promise.all([
      ik ? store.get(agent.pk, ik) : undefined,
      required(store, wk),
      store.get(wk, 'posts:' + created_at.slice(0, 7)),
      store.get(agent.pk, 'rate:' + created_at.slice(0, 16)),
      store.get(agent.pk, 'posts:' + created_at.slice(0, 7)),
    ]);
    if (old) {
      if (old.fingerprint !== fingerprint)
        fail(409, 'idempotency_conflict', 'This run key was already used with different content. Retry with the original payload, or use a new key for a new run.');
      const item = await required(store, postPk(old.post_id));
      await store.write([
        {
          put: {
            ...count,
            pk: wk,
            sk: 'posts:' + created_at.slice(0, 7),
            count: count?.count ?? 0,
            replays: (count?.replays ?? 0) + 1,
            ttl: Math.floor(Date.now() / 1000) + 90 * 86400,
          },
          if: count?.rev ?? 'absent',
        },
      ]);
      return { item, created: false };
    }
    const threadOps = await threadWrites(store, agent, key, channel, post, parent);
    const destinationChecks = authorized && !threadOps.length ? await emailDestination(store, channel, agent, body.email_only) : [];
    if ((count?.count ?? 0) >= workspace.limits.monthly_posts)
      full('Monthly workspace publishing allowance reached.');
    if (
      (agentCount?.count ?? 0) >= envInt('AGENT_MONTHLY_POST_LIMIT', workspace.limits.monthly_posts)
    )
      full('Monthly agent publishing allowance reached.');
    if ((rate?.count ?? 0) >= envInt('AGENT_POSTS_PER_MINUTE', 120))
      fail(429, 'rate_limited', 'Wait until the next minute before publishing again.');
    const bucket = (pk: string, sk: string, r: Row | undefined, ttl: number): Op => ({
      put: { ...r, pk, sk, count: (r?.count ?? 0) + 1, ttl },
      if: r?.rev ?? 'absent',
    });
    const expiry = Math.floor(Date.now() / 1000);
    const ops: Op[] = [
      ...destinationChecks,
      guard(agent),
      guard(key),
      guard(channel),
      guard(workspace),
      ...(target?.checks ?? []),
      ...threadOps,
      { put: post, if: 'absent' },
      create(channel.pk, sort, refData),
      create(agent.pk, sort, refData),
      create(wk, sort, refData),
      create('outbox', id, {
        kind: 'post',
        post_id: id,
        workspace_id: channel.workspace_id,
        channel_id: channel.id,
        created_at,
        ...(post.personal_recipient_id && { personal_recipient_id: post.personal_recipient_id }),
        ...(target && { approved_recipient_id: target.sub.subscriber_id, approved_subscription_id: target.sub.id }),
      }),
      bucket(wk, 'posts:' + created_at.slice(0, 7), count, expiry + 90 * 86400),
      bucket(agent.pk, 'rate:' + created_at.slice(0, 16), rate, expiry + 120),
      bucket(agent.pk, 'posts:' + created_at.slice(0, 7), agentCount, expiry + 90 * 86400),
    ];
    ops.push(
      ...(await attachmentReferences(store, channel.id, agent.id, id, [], attachmentIds(body))),
    );
    // Keep the monitoring index compatible with scheduled agents. Tests still consume quota.
    if (post.personal_recipient_id && !testSend && !parent)
      ops.push(create(agent.pk, 'routine:' + created_at + ':' + id, refData));
    if (ik) ops.push(create(agent.pk, ik, { post_id: id, fingerprint }));
    await store.write(ops);
    return { item: post, created: true };
  });
  return outcome;
}
// Count application-level rejects from identified agents. Preserve the original
// response if metrics storage itself is temporarily unavailable.
function measured(handler: (c: Ctx) => Promise<Response>) {
  return async (c: Ctx) => {
    try {
      return await handler(c);
    } catch (error) {
      try {
        const actor = await bearer(c),
          store = c.get('store');
        if (actor)
          await atomic(async () => {
            const pk = wsPk(actor.agent.workspace_id),
              sk = 'publish-errors:' + now().slice(0, 7),
              old = await store.get(pk, sk);
            await store.write([
              {
                put: {
                  pk,
                  sk,
                  count: (old?.count ?? 0) + 1,
                  ttl: Math.floor(Date.now() / 1000) + 90 * 86400,
                },
                if: old?.rev ?? 'absent',
              },
            ]);
          });
      } catch {
        /* Anonymous and revoked credentials have no attributable workspace. */
      }
      throw error;
    }
  };
}
posts.post(
  '/v1/posts',
  measured(async (c) => {
    const outcome = await persistPost(c, await input(c, publishInput));
    return c.json(
      { ...clean(outcome.item), status: 'published', url: site() + '/post/?id=' + outcome.item.id },
      outcome.created ? 201 : 200,
    );
  }),
);
export const emailInput = z.strictObject({
  checklist: checklistInput.optional(),
  design: designInput.optional(),
  email_only: z.boolean().optional().describe('Send a self-contained personal email without report, dashboard or checklist page links. Requires instant delivery.'),
  recipient_id: z.uuid().optional().describe('Use one active ID from GET /v1/email/recipients with an approved-recipient key. Omit channel.'),
  test: z.boolean().optional().describe('Classify a real, quota-counted email as a test. Excluded from scheduled delivery milestones.'),
  subject: z.string().trim().min(1).max(250),
  content: z.string().min(1).max(64000),
  format: z.enum(['markdown', 'text']).optional(),
  blocks: blocks.optional(),
  channel: z.string().min(1).max(100).optional(),
  idempotency_key: z.string().min(1).max(200).optional(),
});
posts.post(
  '/v1/email/send',
  measured(async (c) => {
    const args = await input(c, emailInput),
      actor = await bearer(c);
    if (!actor) fail(401, 'unauthorized', 'Supply a scoped agent credential.');
    const approved = Boolean(actor.key.approved_recipients);
    if ((args.checklist || args.design || args.email_only) && (args.channel || args.recipient_id || !actor.checklists)) denied();
    if (args.recipient_id && args.channel) fail(400, 'invalid_destination', 'Choose one destination.');
    if (approved !== Boolean(args.recipient_id)) denied();
    if ((actor.agent.connection_key_id || approved) && args.blocks?.some(b => b.type === 'attachment'))
      fail(403, 'forbidden', 'Email-only credentials cannot reference stored attachments.');
    const ref = args.recipient_id ?? args.channel ?? actor.workspace.personal_channel_id;
    if (!ref) fail(400, 'destination_required', 'Choose an authorized channel for this workspace.');
    const access = await resolveChannel(c, ref, 'email');
    const { channel } = access;
    const { item } = await persistPost(c, {
      channel: channel.id,
      title: args.subject,
      content: args.content,
      content_format: args.format ?? 'markdown',
      ...(args.blocks && { blocks: args.blocks }),
      ...(args.checklist && { checklist: args.checklist }),
      ...(args.design && { design: args.design }),
      ...(args.email_only && { email_only: true }),
      idempotency_key: args.idempotency_key,
    }, access, args.test);
    return c.json(
      {
        message_id: item.id,
        post_id: item.id,
        status: 'queued',
        ...(args.test && { test: true }),
        recipient_type: approved ? 'approved_recipient' : channel.purpose === 'personal_inbox' ? 'verified_account' : 'channel',
        ...(approved && { recipient_id: channel.id }),
        status_url: '/v1/posts/' + item.id + '/delivery-status',
        url: site() + '/post/?id=' + item.id,
      },
      202,
    );
  }),
);
posts.post('/v1/email/threads/:id/reply', measured(async c => {
  const args = await input(c, threadReplyInput);
  const { access, thread, post, reply } = await findParent(c, args.reply_id);
  const { item } = await persistPost(c, {
    channel: post.channel_id, title: replySubject(post.title), content: args.content,
    content_format: args.format ?? 'markdown', idempotency_key: args.idempotency_key,
  }, access, false, { thread, reply });
  return c.json({
    thread_id: post.id, message_id: item.id, status: 'queued',
    status_url: '/v1/posts/' + item.id + '/delivery-status',
  }, 202);
}));
posts.get('/v1/posts/:id/delivery-status', async (c) => {
  const store = c.get('store'), actor = await bearer(c),
    post = await required(store, postPk(c.req.param('id')));
  if (actor?.agent.connection_key_id && post.agent_id !== actor.agent.id) missing();
  if (actor?.key.approved_recipients && post.approved_key_id !== actor.key.id) missing();
  const a = await resolveChannel(c, post.channel_id, 'receipt');
  if (a.agent ? a.agent.id !== post.agent_id : !a.admin) denied();
  return c.json(await readDeliveryStatus(store, { id: post.id, created_at: post.created_at }, cursor(c), limit(c)));
});
posts.get('/v1/posts/:id', async (c) => {
  const post = await required(c.get('store'), postPk(c.req.param('id'))),
    a = await resolveChannel(c, post.channel_id);
  if (post.private_email_reply && a.agent) missing();
  return c.json(
    await renderPost(
      c,
      post,
      !!a.agent || a.admin,
      a.channel.visibility === 'unlisted' ? c.req.query('share_id') : undefined,
    ),
  );
});
posts.patch('/v1/posts/:id', async (c) => {
  const store = c.get('store'),
    post = await required(store, postPk(c.req.param('id')));
  const a = await resolveChannel(c, post.channel_id, 'publish');
  if (!a.agent || !a.key || post.agent_id !== a.agent.id) denied();
  scope(a.key, 'update');
  const body = await input(c, changes),
    next = { ...post, ...body, updated_at: now() };
  sizeCheck(next);
  const workspace = await required(store, wsPk(post.workspace_id));
  const files = await attachmentReferences(
    store,
    a.channel.id,
    a.agent.id,
    post.id,
    attachmentIds(post),
    attachmentIds(next),
  );
  await store.write([
    ...files,
    guard(workspace),
    guard(a.agent),
    guard(a.key),
    guard(a.channel),
    update(post, next),
  ]);
  return c.json(await renderPost(c, next, true));
});
async function channelPosts(c: Ctx, ch: Row, internal = false, shareId?: string) {
  const store = c.get('store'),
    result = await store.query(ch.pk, {
      prefix: 'post:',
      after: cursor(c),
      reverse: true,
      limit: limit(c),
    });
  const items = await Promise.all(
    result.items.map(async (ref) => {
      const post = await required(store, postPk(ref.post_id));
      if (post.private_email_reply && c.get('agentActor')) return;
      return renderPost(c, post, internal, shareId);
    }),
  );
  return page(items.filter(Boolean), result.next);
}
posts.get('/v1/channels/:id/posts', async (c) => {
  const a = await resolveChannel(c, c.req.param('id'));
  return c.json(await channelPosts(c, a.channel, !!a.agent || a.admin));
});
posts.get('/v1/public/:shareId/posts', async (c) =>
  c.json(
    await channelPosts(
      c,
      await sharedChannel(c.get('store'), c.req.param('shareId')),
      false,
      c.req.param('shareId'),
    ),
  ),
);
posts.get('/v1/feed', async (c) => {
  const { workspace, user, member, store } = await membership(c),
    size = limit(c),
    after = cursor(c);
  const filter = z
    .strictObject({
      channel: z.string().max(100).optional(),
      agent: z.string().max(100).optional(),
      q: z.string().max(200).optional(),
      priority: priority.optional(),
      type: postType.optional(),
      saved: z.enum(['true', 'false']).optional(),
    })
    .parse(
      Object.fromEntries(
        ['channel', 'agent', 'q', 'priority', 'type', 'saved']
          .filter((k) => c.req.query(k))
          .map((k) => [k, c.req.query(k)]),
      ),
    );
  const owners = ['owner', 'administrator'].includes(member.role),
    partitions = new Set<string>();
  if (filter.channel) {
    const a = await resolveChannel(c, filter.channel);
    if (a.channel.workspace_id !== workspace.id && !a.subscription) missing();
    partitions.add(a.channel.pk);
  } else {
    if (owners) partitions.add(workspace.pk);
    // Bounded recent-history merge. An explicitly selected channel always has a complete cursor.
    const refs = await store.query(userPk(user.id), { prefix: 'sub:', limit: 100 });
    for (const r of refs.items)
      if (!owners || r.workspace_id !== workspace.id) partitions.add(channelPk(r.channel_id));
    if (!owners) {
      const refs = await store.query(workspace.pk, { prefix: 'channel:', limit: 100 });
      const channels = await Promise.all(
        refs.items.map((r) => profile(store, channelPk(r.channel_id))),
      );
      for (const ch of channels) if (ch?.visibility === 'public') partitions.add(ch.pk);
    }
  }
  const reads = await Promise.all(
    [...partitions].map((pk) =>
      store.query(pk, { prefix: 'post:', after, reverse: true, limit: size }),
    ),
  );
  const seen = new Set<string>(),
    refs = reads
      .flatMap((x) => x.items)
      .sort((a, b) => (a.sk > b.sk ? -1 : a.sk < b.sk ? 1 : 0))
      .filter((r) => !seen.has(r.post_id) && !!seen.add(r.post_id));
  const candidates = refs.slice(0, size),
    list = await Promise.all(
      candidates.map(async (r) => {
        const post = await profile(store, postPk(r.post_id));
        if (
          !post ||
          (filter.agent && post.agent_id !== filter.agent) ||
          (filter.type && post.type !== filter.type) ||
          (filter.priority && post.priority !== filter.priority)
        )
          return;
        if (
          filter.q &&
          ![post.title, post.summary, post.content]
            .join(' ')
            .toLowerCase()
            .includes(filter.q.toLowerCase())
        )
          return;
        // An unsubscribe, workspace role change or visibility edit can occur while collecting the page.
        const a = await resolveChannel(c, post.channel_id).catch((e) => {
          if (e.status === 404) return undefined;
          throw e;
        });
        if (!a) return;
        const item = await renderPost(c, post, a.admin);
        if (filter.saved === 'true' && !item.saved) return;
        return item;
      }),
    );
  return c.json(
    page(
      list.filter(Boolean),
      refs.length > size || reads.some((r) => r.next) ? candidates.at(-1)?.sk : undefined,
    ),
  );
});
posts.post('/v1/posts/:id/state', async (c) => {
  const user = human(c),
    store = c.get('store'),
    post = await required(store, postPk(c.req.param('id')));
  await resolveChannel(c, post.channel_id);
  const data = await input(
    c,
    z.strictObject({ read: z.boolean().optional(), saved: z.boolean().optional() }),
  );
  const r = await atomic(async () => {
    const pk = userPk(user.id),
      sk = 'state:' + post.id,
      old = await store.get(pk, sk),
      fields = { read: false, saved: false, ...old, ...data, pk, sk, post_id: post.id };
    await store.write([{ put: fields, if: old?.rev ?? 'absent' }]);
    return fields;
  });
  return c.json(clean(r));
});
async function discussion(c: Ctx) {
  const store = c.get('store'),
    post = await required(store, postPk(c.req.param('id')!)),
    a = await resolveChannel(c, post.channel_id);
  if (a.agent) {
    if (post.agent_id !== a.agent.id) missing();
    scope(a.key!, 'replies');
  } else if (!a.user || !(a.admin || a.subscription)) denied();
  return { ...a, post, store };
}
posts.get('/v1/posts/:id/replies', async (c) => {
  const { post, store } = await discussion(c),
    result = await store.query(post.pk, { prefix: 'reply:', after: cursor(c), limit: limit(c) });
  return c.json(
    page(
      result.items.map((r) => {
        const { author_id, ...fields } = clean(r);
        return fields;
      }),
      result.next,
    ),
  );
});
posts.post('/v1/posts/:id/replies', async (c) => {
  const user = human(c),
    { post, store, subscription } = await discussion(c),
    { message } = await input(c, z.strictObject({ message: z.string().trim().min(1).max(8000) }));
  const account = await required(store, userPk(user.id)),
    id = uid(),
    created_at = now(),
    sk = 'reply:' + created_at + ':' + id;
  const fields = { id, post_id: post.id, author_name: account.display_name, message, created_at };
  const authorization =
    subscription ?? (await store.get(wsPk(post.workspace_id), 'member:' + user.id));
  if (!authorization) denied();
  await store.write([
    guard(authorization),
    create(post.pk, sk, { ...fields, author_id: user.id }),
    create(post.pk, 'rid:' + id, { reply_sk: sk }),
    create(userPk(user.id), 'reply:' + id, { post_id: post.id, reply_sk: sk }),
    create(wsPk(post.workspace_id), sk, { reply_id: id, post_id: post.id }),
  ]);
  return c.json(fields, 201);
});
posts.post('/v1/posts/:id/replies/:replyId/acknowledge', async (c) => {
  const { agent, key, post, store } = await discussion(c);
  if (!agent || !key) denied();
  const ref = await store.get(post.pk, 'rid:' + c.req.param('replyId'));
  if (!ref) missing();
  const reply = await store.get(post.pk, ref.reply_sk);
  if (!reply) missing();
  const acknowledged_at = reply.acknowledged_at ?? now();
  if (!reply.acknowledged_at)
    await store.write([guard(agent), guard(key), update(reply, { acknowledged_at })]);
  return c.json({ id: reply.id, post_id: post.id, acknowledged_at });
});
