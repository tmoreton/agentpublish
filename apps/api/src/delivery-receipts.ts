import { atomic, hash as digest } from './model.js';
import type { Store, Op } from './store.js';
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
export type Receipt = { post: string; recipient: string };
export const receipt = (post: string, subscription: string): Receipt => ({
  post,
  recipient: digest(subscription),
});
export const itemReceipts = (items: Item[]) => items.map((i) => receipt(i.post.id, i.sub.id));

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
    const ops: Op[] = [];
    for (let i = 0; i < unique.length; i++) {
      const old = rows[i],
        ref = unique[i];
      const rank = providerFinal && status === 'failed' ? 6 : states[status];
      if (old && (old.rank ?? states[old.status as Status]) >= rank) continue;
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
