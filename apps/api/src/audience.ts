import { Hono } from 'hono';
import { z } from 'zod';
import type { Env } from './env.js';
import type { Row, Store, Op } from './store.js';
import {
  adminChannel,
  atomic,
  audit,
  channelPk,
  clean,
  create,
  cursor,
  denied,
  fail,
  frequency,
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
  profile,
  required,
  secret,
  site,
  timezone,
  uid,
  update,
  userPk,
  wsPk,
  type Human,
} from './model.js';

export const audience = new Hono<Env>();
const deliveryPrefs = z.strictObject({
  frequency: frequency.optional(),
  timezone: timezone.optional(),
  push: z.boolean().optional(),
  share_id: z.string().max(100).optional(),
});
type Preferences = z.infer<typeof deliveryPrefs>;
async function subscribe(
  store: Store,
  channelId: string,
  user: Human,
  prefs: Preferences,
  invite?: { pk: string; sk: string },
) {
  return atomic(async () => {
    const ch = await required(store, channelPk(channelId)),
      workspace = await required(store, wsPk(ch.workspace_id));
    if (ch.purpose === 'personal_inbox' && ch.owner_id !== user.id) missing();
    const [old, member, inv, account] = await Promise.all([
      store.get(ch.pk, 'sub:' + user.id),
      store.get(workspace.pk, 'member:' + user.id),
      invite ? store.get(invite.pk, invite.sk) : undefined,
      profile(store, userPk(user.id)),
    ]);
    const extra: Op[] = [];
    if (invite) {
      if (
        !inv ||
        inv.channel_id !== ch.id ||
        inv.email !== user.email.toLowerCase() ||
        inv.ttl <= Date.now() / 1000 ||
        inv.status !== 'pending'
      )
        fail(404, 'invalid_invitation', 'Invitation expired or unavailable for this email.');
      extra.push(update(inv, { status: 'accepted', accepted_at: now() }));
    }
    const active = old?.status === 'active',
      admin = member && ['owner', 'administrator'].includes(member.role);
    const single = ch.purpose === 'approved_recipient';
    if (single && (ch.visibility !== 'private' || hash(user.email.toLowerCase()) !== ch.recipient_hash ||
        (ch.recipient_user_id && ch.recipient_user_id !== user.id) || (!active && !invite))) missing();
    if (
      !invite &&
      !admin &&
      !active &&
      ch.visibility !== 'public' &&
      !(ch.visibility === 'unlisted' && prefs.share_id === ch.share_id)
    )
      missing();
    if (!active && ch.subscriber_count >= workspace.limits.subscribers)
      full('The channel subscriber limit has been reached.');
    const id = old?.id ?? uid(),
      created_at = active ? old.created_at : now();
    const data = {
      id,
      email: user.email.toLowerCase(),
      subscriber_id: user.id,
      channel_id: ch.id,
      workspace_id: workspace.id,
      channel_name: ch.name,
      status: 'active',
      frequency: prefs.frequency ?? old?.frequency ?? account?.frequency ?? 'daily',
      timezone: prefs.timezone ?? old?.timezone ?? account?.timezone ?? 'UTC',
      push: prefs.push ?? old?.push ?? false,
      ...(single && { consent_id: active ? old.consent_id : uid(), push: false }),
      created_at,
    };
    if (!active) extra.push(update(ch, { subscriber_count: ch.subscriber_count + 1,
      ...(single && { recipient_user_id: user.id }) }));
    else extra.push(guard(ch));
    if (!old)
      extra.push(
        create('sub:' + id, 'meta', { channel_id: ch.id, subscriber_id: user.id }),
        create(workspace.pk, 'subscription:' + id, { channel_id: ch.id, subscriber_id: user.id }),
        create(userPk(user.id), 'relationship:' + ch.id, {
          channel_id: ch.id,
          workspace_id: workspace.id,
        }),
      );
    await store.write([
      ...extra,
      { put: { pk: ch.pk, sk: 'sub:' + user.id, ...data }, if: old?.rev ?? 'absent' },
      {
        put: {
          pk: userPk(user.id),
          sk: 'sub:' + ch.id,
          workspace_id: workspace.id,
          channel_id: ch.id,
        },
      },
    ]);
    return data;
  });
}
export async function removeSubscription(
  store: Store,
  channelId: string,
  userId: string,
  expected?: { id: string; created_at: string },
) {
  return atomic(async () => {
    const pk = channelPk(channelId),
      sub = await store.get(pk, 'sub:' + userId);
    if (
      !sub ||
      sub.status !== 'active' ||
      (expected && (sub.id !== expected.id || sub.created_at !== expected.created_at))
    )
      return;
    const ch = await required(store, pk);
    await store.write([
      update(sub, { status: 'unsubscribed', unsubscribed_at: now() }),
      update(ch, { subscriber_count: Math.max(0, ch.subscriber_count - 1) }),
      { del: { pk: userPk(userId), sk: 'sub:' + channelId } },
    ]);
  });
}
audience.post('/v1/channels/:id/subscriptions', async (c) => {
  const user = human(c),
    prefs = await input(c, deliveryPrefs, true);
  return c.json(await subscribe(c.get('store'), c.req.param('id'), user, prefs), 201);
});
audience.get('/v1/subscriptions', async (c) => {
  const user = human(c),
    store = c.get('store');
  const refs = await store.query(userPk(user.id), {
    prefix: 'sub:',
    after: cursor(c),
    limit: limit(c),
  });
  const subs = await Promise.all(
    refs.items.map((r) => store.get(channelPk(r.channel_id), 'sub:' + user.id)),
  );
  return c.json(page(subs.filter((s): s is Row => s?.status === 'active').map(clean), refs.next));
});
audience.delete('/v1/subscriptions/:id', async (c) => {
  const user = human(c),
    store = c.get('store'),
    ref = await required(store, 'sub:' + c.req.param('id'));
  if (user.id !== ref.subscriber_id) await adminChannel(c, ref.channel_id);
  await removeSubscription(store, ref.channel_id, ref.subscriber_id);
  return c.body(null, 204);
});
audience.get('/v1/channels/:id/subscribers', async (c) => {
  const { channel, store } = await adminChannel(c, c.req.param('id'));
  const result = await store.query(channel.pk, {
    prefix: 'sub:',
    after: cursor(c),
    limit: limit(c),
  });
  return c.json(page(result.items.map(clean), result.next));
});
function publicInvitation(r: Row) {
  const { token_hash, ...data } = clean(r);
  return {
    ...data,
    status: r.status === 'pending' && r.ttl <= Date.now() / 1000 ? 'expired' : r.status,
  };
}
async function findLegacyInvitation(store: Store, channelPk: string, email: string) {
  let after: string | undefined;
  do {
    const page = await store.query(channelPk, { prefix: 'invite:', after, limit: 50 });
    const invite = page.items.find(r => r.email === email && r.ttl > Date.now() / 1000);
    if (invite) return invite;
    after = page.next;
  } while (after);
}
audience.get('/v1/channels/:id/invitations', async (c) => {
  const { channel, store } = await adminChannel(c, c.req.param('id'));
  const result = await store.query(channel.pk, {
    prefix: 'invite:',
    after: cursor(c),
    limit: limit(c),
  });
  return c.json(page(result.items.map(publicInvitation), result.next));
});
audience.post('/v1/channels/:id/invitations', async (c) => {
  const { email } = await input(c, z.strictObject({ email: z.email().max(254).toLowerCase() }));
  const emailHash = hash(email);
  return atomic(async () => {
    const { channel, workspace, user, member, store } = await adminChannel(c, c.req.param('id'));
    if (channel.purpose === 'personal_inbox')
      fail(400, 'private_inbox', 'Create another channel to invite subscribers.');
    if (channel.purpose === 'approved_recipient' &&
        (member.role !== 'owner' || channel.recipient_hash !== emailHash)) denied();
    const recipientKey = 'invite-recipient:' + emailHash;
    const previous = await store.get(channel.pk, recipientKey);
    if (previous && previous.ttl > Date.now() / 1000) {
      const invite = await store.get(channel.pk, 'invite:' + previous.id);
      if (invite && invite.ttl > Date.now() / 1000 &&
          !(channel.purpose === 'approved_recipient' && invite.status === 'accepted' && !channel.subscriber_count))
        return c.json(publicInvitation(invite), 200);
    }
    const emailKey = 'invited-email:' + emailHash;
    const hint = await profile(store, emailKey);
    // Old invites had only a mailbox signup hint. Keep its original expiry when
    // inviting the same address elsewhere during the transition.
    const legacyUntil = hint?.legacy_lookup_until ?? hint?.ttl ?? 0;
    if (channel.purpose !== 'approved_recipient' && legacyUntil > Date.now() / 1000) {
      const existing = await findLegacyInvitation(store, channel.pk, email);
      if (existing) {
        await store.write([
          guard(member), guard(channel), guard(existing),
          { put: { pk: channel.pk, sk: recipientKey, id: existing.id, ttl: existing.ttl }, if: previous?.rev ?? 'absent' },
        ]);
        return c.json(publicInvitation(existing), 200);
      }
    }
    if (channel.subscriber_count >= workspace.limits.subscribers)
      full('The channel subscriber limit has been reached.');
    const invitation = await prepareInvitation(store, workspace, channel, user, email, previous, hint);
    await store.write([guard(member), guard(channel), ...invitation.ops]);
    return c.json(invitation.data, 201);
  });
});

// A single-recipient channel and its invitation must commit in the same transaction.
export async function prepareInvitation(store: Store, workspace: Row, channel: Row, user: Human,
  email: string, previous?: Row, existingHint?: Row) {
    const recipientKey = 'invite-recipient:' + hash(email), emailKey = 'invited-email:' + hash(email);
    const hint = existingHint ?? await profile(store, emailKey);
    const legacyUntil = hint?.legacy_lookup_until ?? hint?.ttl ?? 0;
    const token = secret(), digest = hash(token), id = uid(), created_at = now();
    const ttl = Math.floor(Date.now() / 1000) + 7 * 86400;
    const invite_url = site() + '/invite/#token=' + token;
    const data = { id, email, status: 'pending', workspace_id: workspace.id, channel_id: channel.id,
      created_at, expires_at: new Date(ttl * 1000).toISOString() };
    const budgetKey = 'invite-quota:' + created_at.slice(0, 7);
    const usage = await store.get(workspace.pk, budgetKey);
    if ((usage?.count ?? 0) >= workspace.limits.monthly_emails) full('Monthly invitation allowance reached.');
    const ops: Op[] = [
      {
        put: { pk: workspace.pk, sk: budgetKey, count: (usage?.count ?? 0) + 1,
          ttl: Math.floor(Date.now() / 1000) + 40 * 86400 },
        if: usage?.rev ?? 'absent',
      },
      { put: { pk: channel.pk, sk: recipientKey, id, ttl }, if: previous?.rev ?? 'absent' },
      { put: { pk: emailKey, sk: 'meta', ttl, legacy_lookup_until: legacyUntil }, if: hint?.rev ?? 'absent' },
      create(channel.pk, 'invite:' + id, { ...data, token_hash: digest, ttl }),
      create('invite:' + digest, 'meta', { channel_id: channel.id, id, ttl }),
      create('outbox', 'invite:' + id, {
        kind: 'invitation', workspace_id: workspace.id, channel_id: channel.id,
        email, invite_url, invitation_id: id, created_at, ttl,
      }),
      audit(workspace.id, user.id, 'invitation.create', id),
    ];
    return { ops, data: { ...data, invite_url } };
}
audience.post('/v1/invitations/accept', async (c) => {
  const user = human(c),
    store = c.get('store'),
    body = await input(c, deliveryPrefs.extend({ token: z.string().min(20).max(100) }));
  const ref = await required(store, 'invite:' + hash(body.token));
  const data = await subscribe(store, ref.channel_id, user, body, {
    pk: channelPk(ref.channel_id),
    sk: 'invite:' + ref.id,
  });
  return c.json(data, 201);
});
