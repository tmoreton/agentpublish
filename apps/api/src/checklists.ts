import { reportDesign } from './email-design.js';
import { checklistPage, renderList } from './checklist-page.js';
import { Hono } from 'hono';
import { z } from 'zod';
import { rateLimit } from './auth.js';
import { personalDestination, suppressKey } from './delivery-receipts.js';
import type { Item } from './delivery-format.js';
import type { Env } from './env.js';
import {
  agentPk, atomic, bearer, channelPk, create, denied, fail, guard, hash, human, input, missing,
  originalConnection, postPk, profile, required, scope, secret, site, timezone, uid, userPk, wsPk, type Ctx,
} from './model.js';
import type { Row, Store } from './store.js';

const taskId = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const checklistInput = z.strictObject({
  timezone: timezone.optional(),
  items: z.array(z.strictObject({
    id: taskId.describe('Stable opaque ID for this task. Use a new ID for a new request.'),
    label: z.string().trim().min(1).max(300).regex(/^[^\p{Cc}]+$/u),
    url: z.url({ protocol: /^https$/ }).max(1024).optional(),
  })).min(1).max(25).refine(items => new Set(items.map(x => x.id)).size === items.length, 'Duplicate task ID.'),
});
export type Checklist = z.infer<typeof checklistInput>;
export const statusInput = z.strictObject({ ids: z.array(taskId).min(1).max(100) });
const editInput = z.strictObject({
  id: taskId, version: z.union([z.uuid(), z.literal('new')]),
  action: z.enum(['done', 'tomorrow', 'week', 'dismissed', 'open']),
});
type Edit = z.infer<typeof editInput>;
const ttl = (days: number) => Math.floor(Date.now() / 1000) + days * 86400;
const stateKey = (id: string) => 'checklist:' + hash(id);
const visible = (row?: Row) => row && row.ttl * 1000 > Date.now() ? row : undefined;
const status = (id: string, row?: Row) => ({
  id, state: row?.state ?? 'open', version: row?.version ?? 'new', ...(row?.until && { until: row.until }),
});

async function readStates(store: Store, agent: string, ids: string[]) {
  return Promise.all(ids.map(async id => status(id, visible(await store.get(agentPk(agent), stateKey(id))))));
}

export function personalItem({ post, channel, sub }: Item) {
  return channel.purpose === 'personal_inbox' && !!post.agent_id && !!channel.owner_id &&
    channel.owner_id === post.personal_recipient_id && sub.subscriber_id === channel.owner_id;
}

// One unguessable, expiring capability per delivery. Never put it on a post, in
// the HTML fallback, or in a delivery receipt accessible to the publishing agent.
export async function issueChecklist(store: Store, item: Item, sender: string) {
  const { post, sub } = item;
  if (!post.checklist || !personalItem(item)) return;
  const token = secret();
  await store.write([create('checklist-token:' + hash(token), 'meta', {
    post: post.id, subscription: sub.id, recipient: hash(sub.email), sender, ttl: ttl(7),
  })]);
  return token;
}

// Check the original grant and current mailbox even when a signed-in report
// or a forwarded/stale email still contains the original task IDs.
async function current(store: Store, post: Row, grant?: Row) {
  const owner = post.personal_recipient_id;
  if (!owner || !post.checklist) missing();
  const [channel, sub, agent, user, workspace] = await Promise.all([
    required(store, channelPk(post.channel_id)), store.get(channelPk(post.channel_id), 'sub:' + owner),
    required(store, agentPk(post.agent_id)), required(store, userPk(owner)), required(store, wsPk(post.workspace_id)),
  ]);
  if (!sub || sub.status !== 'active' || sub.frequency === 'none' || sub.subscriber_id !== owner ||
      channel.purpose !== 'personal_inbox' || channel.visibility !== 'private' || channel.owner_id !== owner ||
      [agent, user, channel, sub].some(r => r.workspace_id !== workspace.id) ||
      workspace.personal_channel_id !== channel.id || user.personal_channel_id !== channel.id ||
      !agent.channel_ids.includes(channel.id) || user.email !== sub.email ||
      (grant && (grant.subscription !== sub.id || grant.recipient !== hash(sub.email))) ||
      await personalDestination(store, agent.id, owner) !== sub.email || await profile(store, suppressKey(sub.email))) missing();
  const credential = await store.get(agent.pk, 'cred:' + agent.connection_key_id);
  if (!credential || !originalConnection(agent, credential)) missing();
  const key = await required(store, 'key:' + credential.credential_hash);
  if (!originalConnection(agent, key)) missing();
  return { guards: [post, user, channel, sub, workspace, agent, credential, key], zone: post.checklist.timezone || user.timezone || 'UTC' };
}

function onDate(zone: string, days: number) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, day: '2-digit', month: '2-digit', year: 'numeric' })
    .formatToParts(Date.now());
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  return new Date(Date.UTC(+p.year, +p.month - 1, +p.day + days)).toISOString().slice(0, 10);
}

async function checklist(store: Store, post: Row, edit?: Edit, grant?: Row) {
  const { items }: Checklist = post.checklist ?? missing();
  const { guards, zone } = await current(store, post, grant);
  if (edit) {
    if (!items.some(x => x.id === edit.id)) missing();
    const pk = agentPk(post.agent_id), sk = stateKey(edit.id);
    await atomic(async () => {
      const old = await store.get(pk, sk);
      const state = visible(old);
      if (status(edit.id, state).version !== edit.version) {
        if (state?.previous === edit.version && state.action === edit.action) return;
        fail(409, 'stale_task', 'This task changed. Reopen the checklist.');
      }
      const days = edit.action === 'tomorrow' ? 1 : edit.action === 'week' ? 7 : 0;
      const row = {
        pk, sk, version: uid(), previous: edit.version, action: edit.action,
        ...(days ? { state: 'snoozed', until: onDate(zone, days) } : { state: edit.action }),
        ttl: ttl(90),
      };
      await store.write([...guards.map(guard), ...(grant ? [guard(grant)] : []), { put: row, if: old?.rev ?? 'absent' }]);
    });
  }
  const states = await readStates(store, post.agent_id, items.map(x => x.id));
  const today = onDate(zone, 0);
  return { items: items.map((item, i) => {
    const s = states[i], open = s.state === 'open' || (s.state === 'snoozed' && s.until <= today);
    return { ...item, ...s, open, summary: open ? 'Open' : s.state === 'snoozed' ? 'Snoozed until ' + s.until
      : s.state === 'done' ? 'Completed' : 'Dismissed' };
  }) };
}

export const checklistRoutes = new Hono<Env>();
checklistRoutes.post('/v1/email/checklist/status', async c => {
  const actor = await bearer(c);
  if (!actor?.checklists) denied();
  scope(actor.key, 'delivery:read:own');
  const { ids } = await input(c, statusInput);
  return c.json({ items: await readStates(c.get('store'), actor.agent.id, [...new Set(ids)]) });
});
checklistRoutes.on(['GET', 'POST'], '/v1/posts/:id/checklist', async c => {
  const html = c.req.header('Accept')?.includes('text/html') && !c.req.header('Authorization');
  if (html && !c.get('user')) return c.html(checklistPage('Sign in to open your checklist',
    '<p>Sign in to AgentPublish with the email address that received this list, then return here.</p>' +
    '<a href="/login/?switch=1" target="_blank" rel="noopener">Sign in</a> · <a href="">I’ve signed in. Open checklist</a>'));
  const owner = human(c), store = c.get('store');
  const post = await required(store, postPk(c.req.param('id')!));
  if (post.personal_recipient_id !== owner.id) missing();
  if (html) {
    if (c.req.method === 'POST') {
      if (c.req.header('Origin') !== new URL(site()).origin) denied();
      const edit = await formEdit(c);
      if (!edit) return c.html(checklistPage('Choose one action', '<p>Check the box or choose one option.</p><a href="">Back to checklist</a>'), 400);
      await checklist(store, post, edit);
      return c.redirect(site() + '/api/v1/posts/' + encodeURIComponent(post.id) + '/checklist', 303);
    }
    const { items } = await checklist(store, post);
    return c.html(renderList(post.title, items, site() + '/post/?id=' + encodeURIComponent(post.id), reportDesign(post.design)));
  }
  return c.json(await checklist(store, post, c.req.method === 'POST' ? await input(c, editInput) : undefined));
});

async function formEdit(c: Ctx) {
  const { task_key: id, version, complete, choice } = await c.req.parseBody({ all: true });
  if (complete !== undefined && (complete !== 'done' || choice)) return;
  return editInput.safeParse({ id, version, action: complete || choice }).data;
}

// Gmail proxies requests without cookies. Only this exact path uses AMP CORS.
// Neither the sender header nor CORS alone grants access.
export const ampPath = '/email/checklist';
export async function ampRequest(c: Ctx) {
  if (!['GET', 'POST'].includes(c.req.method) || c.req.header('Authorization') || c.req.header('Cookie')) denied();
  const store = c.get('store');
  const token = c.req.query('token');
  if (!token || !/^[\w-]{43}$/.test(token)) denied();
  const grant = visible(await profile(store, 'checklist-token:' + hash(token)));
  if (!grant) missing();
  const sender = c.req.header('AMP-Email-Sender');
  if (sender) {
    if (sender !== grant.sender) denied();
    c.header('AMP-Email-Allow-Sender', sender);
  } else {
    const origin = c.req.header('Origin');
    if (origin !== 'https://mail.google.com' || c.req.query('__amp_source_origin') !== grant.sender) denied();
    c.header('Access-Control-Allow-Origin', origin);
    c.header('AMP-Access-Control-Allow-Source-Origin', grant.sender);
    c.header('Access-Control-Expose-Headers', 'AMP-Access-Control-Allow-Source-Origin');
  }
  await rateLimit(store, 'amp:' + hash(token), 100, 60);
  const post = await required(store, postPk(grant.post));
  let edit: Edit | undefined;
  if (c.req.method === 'POST') {
    edit = await formEdit(c);
    if (!edit) fail(400, 'invalid_action', 'Choose one action.');
  }
  return c.json(await checklist(store, post, edit, grant));
}
