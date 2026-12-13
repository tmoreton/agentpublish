import { Hono } from 'hono';
import type { Env } from './env.js';
import type { Row, Store, Op } from './store.js';
import { suppressKey } from './delivery-receipts.js';
import {
  agentPk, audit, bearer, channelPk, cursor, denied, fail, guard, hash, limit, membership,
  now, page, profile, update, type RecipientGrant,
} from './model.js';

// The recipient is always resolved from a single private channel and its current
// signed-in subscriber. Neither the address nor the consent generation is a send parameter.
async function destination(store: Store, workspace: string, id: string, consent?: string) {
  const channel = await profile(store, channelPk(id));
  if (!channel || channel.workspace_id !== workspace || channel.purpose !== 'approved_recipient' ||
      channel.visibility !== 'private' || !channel.recipient_user_id || channel.subscriber_count !== 1) return;
  const sub = await store.get(channel.pk, 'sub:' + channel.recipient_user_id);
  if (!sub || sub.status !== 'active' || sub.subscriber_id !== channel.recipient_user_id ||
      sub.workspace_id !== workspace || sub.channel_id !== id || !['instant', 'daily', 'weekly'].includes(sub.frequency) ||
      !sub.consent_id || (consent !== undefined && consent !== sub.consent_id) ||
      hash(sub.email) !== channel.recipient_hash) return;
  const suppression = { pk: suppressKey(sub.email), sk: 'meta' };
  const [binding, blocked] = await Promise.all([
    profile(store, 'email:' + channel.recipient_hash), profile(store, suppression.pk),
  ]);
  if (blocked || !binding || binding.user_id !== sub.subscriber_id) return;
  const checks: Op[] = [guard(sub), guard(binding), { check: suppression, if: 'absent' }];
  return { channel, sub, checks, recipient: { id, email: sub.email, frequency: sub.frequency } };
}

export async function grantRecipients(store: Store, workspace: string, ids: string[]) {
  if (new Set(ids).size !== ids.length) fail(400, 'duplicate_recipient', 'Select each recipient once.');
  const checks: Op[] = [];
  const approved_recipients = await Promise.all(ids.map(async id => {
    const target = await destination(store, workspace, id);
    if (!target) fail(409, 'recipient_unavailable', 'Refresh the list and select an active, verified recipient.');
    checks.push(guard(target.channel), ...target.checks);
    return { id, consent_id: target.sub.consent_id as string, email: target.sub.email as string };
  }));
  // DynamoDB transactions cannot include multiple conditions on the same mailbox.
  if (new Set(approved_recipients.map(r => r.email)).size !== ids.length)
    fail(400, 'duplicate_recipient', 'Select only one destination per address.');
  return { checks, grants: approved_recipients.map(({ id, consent_id }) => ({ id, consent_id })) };
}

export async function approvedDestination(store: Store, key: Row, channel: Row) {
  const grant = key.approved_recipients?.find((r: RecipientGrant) => r.id === channel.id);
  if (!grant?.consent_id) denied();
  const target = await destination(store, key.workspace_id, channel.id, grant.consent_id);
  if (!target || channel.rev !== target.channel.rev)
    fail(409, 'recipient_unavailable', 'This recipient is no longer available. Refresh the approved list.');
  return target;
}

// Recheck the exact approval before delivering either an instant message or a digest.
export async function stillApproved(store: Store, post: Row, channel: Row, sub: Row) {
  if (channel.purpose !== 'approved_recipient' || post.approved_recipient_id !== sub.subscriber_id ||
      post.approved_subscription_id !== sub.id || post.approved_consent_id !== sub.consent_id) return false;
  const pk = agentPk(post.agent_id);
  const [agent, credential, target] = await Promise.all([
    profile(store, pk), store.get(pk, 'cred:' + post.approved_key_id),
    destination(store, post.workspace_id, channel.id, sub.consent_id),
  ]);
  return agent?.status === 'active' && agent.workspace_id === post.workspace_id &&
    credential?.status === 'active' && !!target && target.sub.rev === sub.rev &&
    credential.approved_recipients?.some((r: RecipientGrant) => r.id === channel.id && r.consent_id === sub.consent_id);
}

export const approvedRecipients = new Hono<Env>();
approvedRecipients.get('/v1/email/recipients', async c => {
  const actor = await bearer(c), store = c.get('store');
  if (actor && !actor.key.approved_recipients) denied();
  const { workspace } = actor ?? await membership(c, 'owner');
  const after = cursor(c), size = limit(c);
  let refs: { id: string; consent_id?: string }[], next: string | undefined;
  if (actor) {
    const grants = (actor.key.approved_recipients as RecipientGrant[]).filter(r => !after || r.id > after)
      .sort((a, b) => a.id < b.id ? -1 : 1);
    refs = grants.slice(0, size);
    next = grants.length > size ? refs.at(-1)?.id : undefined;
  } else {
    const channels = await store.query(workspace.pk, { prefix: 'channel:', after, limit: size });
    refs = channels.items.map(r => ({ id: r.channel_id }));
    next = channels.next;
  }
  const targets = await Promise.all(refs.map(r => destination(store, workspace.id, r.id, r.consent_id)));
  return c.json(page(targets.flatMap(t => t ? [t.recipient] : []), next));
});

approvedRecipients.delete('/v1/email/recipients/current', async c => {
  const actor = await bearer(c), store = c.get('store');
  if (!actor?.key.approved_recipients) denied();
  const { agent, key } = actor;
  const credential = await store.get(agent.pk, 'cred:' + key.id);
  if (!credential || credential.credential_hash !== key.pk.slice(4)) denied();
  const revoked = { status: 'revoked', revoked_at: now() };
  await store.write([
    guard(agent), update(key, revoked), update(credential, revoked),
    audit(agent.workspace_id, agent.id, 'credential.revoke', key.id),
  ]);
  return c.body(null, 204);
});
