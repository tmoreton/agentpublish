import { agentPk, atomic, create, guard, hash as digest, page, postPk, update, userPk } from './model.js';
import type { Store, Op, Row } from './store.js';
import type { Item } from './delivery-format.js';

export { digest };
export const suppressKey = (email: string) => 'suppressed:' + digest(email.trim().toLowerCase());
const states = {
  queued: 0,
  scheduled: 1,
  failed: 2,
  quota: 3,
  submitted: 4,
  simulated: 4,
  delivered: 5,
  suppressed: 6,
  bounced: 7,
};
export type Status = keyof typeof states;
export type Receipt = { post: string; recipient: string; personal_agent_id?: string | null };
export const receipt = (post: string, subscription: string): Receipt => ({
  post,
  recipient: digest(subscription),
});
export const itemReceipts = (items: Item[]) => items.map(({ post, sub }) => ({
  ...receipt(post.id, sub.id),
  personal_agent_id: post.personal_recipient_id ? post.agent_id as string : null,
}));

export async function personalDestination(store: Store, agentId: string, ownerId: string): Promise<string | undefined> {
  const connection = await store.get(agentPk(agentId), 'connection-delivery');
  return connection?.approved_email ?? (await store.get(userPk(ownerId), 'meta'))?.email;
}

export async function readDeliveryStatus(store: Store, post: { id: string; created_at: string }, after?: string, pageSize = 30) {
  const [result, event] = await Promise.all([
    store.query(postPk(post.id), { prefix: 'delivery:', after, limit: pageSize }),
    store.get('outbox', post.id),
  ]);
  const counts: Record<string, number> = {};
  for (const receipt of result.items) counts[receipt.status] = (counts[receipt.status] ?? 0) + 1;
  const statuses = Object.keys(counts);
  const expired = Date.now() - Date.parse(post.created_at) > 35 * 86400000;
  const status = statuses.length === 0
    ? event ? 'queued' : expired ? 'expired' : 'awaiting_outcome'
    : event || statuses.length > 1 || after || result.next ? 'processing' : statuses[0];
  return {
    message_id: post.id, status, counts,
    provider_confirmation: (counts.delivered ?? 0) > 0,
    counts_scope: after || result.next ? 'page' : 'recorded_receipts',
    next_cursor: page([], result.next).next_cursor,
  };
}

// Older connections have only the per-post receipts. Bound each read to
// one page, resuming on refresh until a retained confirmation is found.
export async function connectionMilestone(store: Store, agent: Row) {
  return atomic(async () => {
    const milestone = await store.get(agent.pk, 'connection-delivery');
    if (milestone && (milestone.delivered_at || !milestone.history_after))
      return { delivered_at: milestone.delivered_at ?? null, delivery_history_pending: false };
    const refs = await store.query(agent.pk, { prefix: 'post:', reverse: true, after: milestone?.history_after, limit: 30 });
    const receipts = await Promise.all(refs.items.map(ref =>
      store.query(postPk(ref.post_id), { prefix: 'delivery:', limit: 1 })));
    const delivered_at = receipts.map(result => result.items[0]).find(row => row?.status === 'delivered')?.updated_at ?? null;
    const fields = { delivered_at, history_after: delivered_at ? null : refs.next ?? null };
    await store.write(milestone ? [update(milestone, fields)] : [guard(agent), create(agent.pk, 'connection-delivery', fields)]);
    return { delivered_at, delivery_history_pending: Boolean(fields.history_after) };
  });
}

async function deliveredMilestones(store: Store, refs: Receipt[], time: number): Promise<Op[]> {
  const ids = await Promise.all(refs.map(async ref => {
    if (ref.personal_agent_id !== undefined) return ref.personal_agent_id;
    // In-flight correlations created before personal_agent_id was recorded.
    const post = await store.get(postPk(ref.post), 'meta');
    return post?.personal_recipient_id ? post.agent_id as string : null;
  }));
  const ops: Op[] = [];
  for (const id of new Set(ids)) {
    if (!id) continue;
    const pk = agentPk(id), milestone = await store.get(pk, 'connection-delivery');
    if (milestone?.delivered_at) continue;
    const fields = { delivered_at: new Date(time).toISOString() };
    if (milestone) ops.push(update(milestone, fields));
    else {
      const agent = await store.get(pk, 'meta');
      if (agent) ops.push(guard(agent), create(pk, 'connection-delivery', fields));
    }
  }
  return ops;
}

export async function mark(
  store: Store,
  refs: Receipt[],
  status: Status,
  time: number,
  providerFinal = false,
) {
  const unique = [...new Map(refs.map((r) => [r.post + ':' + r.recipient, r])).values()];
  if (!unique.length) return;
  await atomic(async () => {
    const rows = await Promise.all(unique.map((r) => store.get('post:' + r.post, 'delivery:' + r.recipient)));
    const ops: Op[] = [], confirmed: Receipt[] = [];
    for (let i = 0; i < unique.length; i++) {
      const old = rows[i],
        ref = unique[i];
      const rank = providerFinal && status === 'failed' ? 6 : states[status];
      if (old && (old.rank ?? states[old.status as Status]) >= rank) continue;
      if (status === 'delivered') confirmed.push(ref);
      ops.push({
        put: {
          pk: 'post:' + ref.post,
          sk: 'delivery:' + ref.recipient,
          status,
          rank,
          method: 'email',
          updated_at: new Date(time).toISOString(),
          ttl: Math.floor(time / 1000) + 35 * 86400,
        },
        if: old?.rev ?? 'absent',
      });
    }
    if (confirmed.length) ops.push(...await deliveredMilestones(store, confirmed, time));
    if (ops.length) await store.write(ops);
  });
}
export async function saveCorrelation(
  store: Store,
  key: string,
  refs: Receipt[],
  time: number,
  simulated: boolean,
) {
  await store.write([
    { put: { pk: 'mail:' + key, sk: 'meta', refs, simulated, ttl: Math.floor(time / 1000) + 35 * 86400 } },
  ]);
}
