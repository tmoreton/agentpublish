import { issueChecklist } from './checklists.js';
import { outboundThread, recordThreadSend, type ThreadHeaders } from './email-threads.js';
import { contactMail, recordContactSend } from './contact-mail.js';
import { randomBytes } from 'node:crypto';
import { atomic, defaultLimits } from './model.js';
import { stillApproved } from './approved-recipients.js';
import { type Row, type Store, type Op } from './store.js';
import {
  digest,
  suppressKey,
  mark,
  receipt,
  itemReceipts,
  personalDestination,
  saveCorrelation,
  type Status,
} from './delivery-receipts.js';
export { digest, suppressKey } from './delivery-receipts.js';
import { formatMail, nextDigest, origin, type Item, type Mail } from './delivery-format.js';
import { connectionEmailName, formatActionEmail } from './email-frame.js';

export type Job =
  | { kind: 'outbox'; id: string }
  | { kind: 'recipient'; post: string; channel: string; user: string; subscription: string }
  | { kind: 'digest'; bucket: string; dueKey: string }
  | { kind: 'duePage'; shard: number; after?: string }
  | { kind: 'recovery'; after?: string };
export type IO = {
  simulated?: boolean;
  enqueue(jobs: Job[]): Promise<void>;
  mail(
    email: string,
    mail: Mail,
    id: string,
  ): Promise<{ status: 'submitted' | 'simulated'; messageId?: string } | void>;
  push(user: string, post: string): Promise<void>;
  now(): number;
};
const lifetime = (t: number, days: number) => Math.floor(t / 1000) + days * 86400;
const del = (r: Row): Op => ({ del: { pk: r.pk, sk: r.sk }, if: r.rev });
const revision = (r: Row | undefined): number | 'absent' => r?.rev ?? 'absent';
const iso = (n: number) => new Date(n).toISOString();
const shardCount = 8;
const batch = 30;

export class Delivery {
  constructor(
    readonly store: Store,
    readonly io: IO,
  ) {}
  async dispatch() {
    await this.io.enqueue([
      { kind: 'recovery' },
      ...Array.from({ length: shardCount }, (_, shard) => ({ kind: 'duePage' as const, shard })),
    ]);
  }
  async run(job: Job): Promise<void> {
    switch (job.kind) {
      case 'recovery': {
        const page = await this.store.query('outbox', { after: job.after, limit: batch });
        await this.io.enqueue([
          ...page.items.map((r) => ({ kind: 'outbox' as const, id: r.sk })),
          ...(page.next ? [{ kind: 'recovery' as const, after: page.next }] : []),
        ]);
        return;
      }
      case 'duePage': {
        const page = await this.store.query('due:' + job.shard, {
          after: job.after,
          before: iso(this.io.now()) + '~',
          limit: batch,
        });
        await this.io.enqueue([
          ...page.items.map((r) => ({ kind: 'digest' as const, bucket: r.bucket, dueKey: r.sk })),
          ...(page.next ? [{ ...job, after: page.next }] : []),
        ]);
        return;
      }
      case 'outbox':
        return this.outbox(job.id);
      case 'recipient':
        return this.recipient(job);
      case 'digest':
        return this.digestMail(job.bucket, job.dueKey);
      default:
        throw new Error('Invalid delivery job');
    }
  }
  private async outbox(id: string) {
    const event = await this.store.get('outbox', id);
    if (!event) return;
    if (event.kind === 'agent_connection') {
      await this.connectionEmail(event);
      return;
    }
    if (event.kind === 'contact') {
      const mail = await contactMail(this.store, event, this.io.now());
      if (mail) await this.once('contact:' + id, event.workspace_id, 'email', async () => {
        const sent = await this.io.mail(event.email, mail, id);
        if (mail.thread && sent?.messageId)
          await recordContactSend(this.store, event, sent.messageId, this.io.now(), mail.thread);
      }, event.agent_id ? [event.agent_id] : []);
    } else if (event.kind === 'invitation') {
      const channel = await this.store.get('channel:' + event.channel_id, 'meta');
      if (
        channel &&
        channel.workspace_id === event.workspace_id &&
        event.ttl > this.io.now() / 1000 &&
        !(await this.store.get(suppressKey(event.email), 'meta'))
      ) {
        await this.once('invite:' + id, event.workspace_id, 'email', async () => {
          await this.io.mail(
            event.email,
            formatActionEmail({
              subject: 'Channel invitation',
              heading: `You’re invited to ${channel.name}`,
              description: channel.purpose === 'approved_recipient'
                ? 'Sign in with this email address to accept private updates from approved agents. Choose how often to receive emails. You can unsubscribe at any time.'
                : 'Sign in with this email address to review your channel invitation.',
              actionLabel: 'Review invitation',
              actionUrl: event.invite_url,
            }),
            id,
          );
        });
      }
    } else if (event.kind === 'post') {
      const channelPk = 'channel:' + event.channel_id;
      const owner = event.personal_recipient_id ?? event.approved_recipient_id;
      let page;
      if (owner) {
        const subscription = await this.store.get(channelPk, 'sub:' + owner);
        if (event.approved_recipient_id && (!subscription || subscription.id !== event.approved_subscription_id ||
            subscription.subscriber_id !== owner || subscription.status !== 'active' ||
            subscription.frequency === 'none' || subscription.created_at > event.created_at)) {
          await mark(this.store, [receipt(event.post_id, event.approved_subscription_id)], 'suppressed', this.io.now());
          await this.store.write([del(event)]);
          return;
        }
        page = { items: subscription && subscription.subscriber_id === owner ? [subscription] : [], next: undefined };
      } else {
        page = await this.store.query(channelPk, { prefix: 'sub:', after: event.cursor, limit: batch });
      }
      const eligible = page.items.filter(
        (r) => r.status === 'active' && r.created_at <= event.created_at && r.frequency !== 'none',
      );
      await mark(
        this.store,
        eligible.map((r) => receipt(event.post_id, r.id)),
        'queued',
        this.io.now(),
      );
      await this.io.enqueue(
        page.items
          .filter(
            (r) =>
              r.status === 'active' && r.created_at <= event.created_at && (r.push || r.frequency !== 'none'),
          )
          .map((r) => ({
            kind: 'recipient',
            channel: event.channel_id,
            post: event.post_id,
            user: r.subscriber_id,
            subscription: r.id,
          })),
      );
      if (page.next) {
        await this.store.write([{ put: { ...event, cursor: page.next }, if: event.rev }]);
        await this.io.enqueue([{ kind: 'outbox', id }]);
        return;
      }
    } else throw new Error('Invalid outbox event');
    await this.store.write([del(event)]);
  }
  private async connectionEmail(event: Row) {
    const now = this.io.now();
    const request = await this.store.get(event.request_pk, 'meta');
    if (!request || request.status !== 'pending' || request.ttl * 1000 <= now ||
        await this.store.get(suppressKey(request.email), 'meta')) {
      await this.store.write([del(event)]);
      return;
    }
    if (event.lease_until > now) return;
    // There is no workspace before the owner approves. Creation rate limits bound this mail.
    // Keep the outbox row for recovery if the worker stops after acquiring its lease.
    const lease = randomBytes(16).toString('hex');
    await this.store.write([{ put: { ...event, lease, lease_until: now + 90_000 }, if: event.rev }]);
    const claimed = await this.store.get(event.pk, event.sk);
    if (claimed?.lease !== lease) return;
    const actionUrl = origin() + '/connect/approve/#token=' + event.verification_token;
    const agent = connectionEmailName(request.agent_name);
    const instruction = request.client === 'strands_bot'
      ? 'Enter the eight-digit connection code in Strands.bot → Connected apps → AgentPublish.'
      : request.client === 'cli'
        ? 'Enter this eight-digit connection code at the AgentPublish CLI confirm prompt.'
        : 'To allow this, give this one-time connection code to ' + agent + ' in the conversation where you requested it.';
    const mail = formatActionEmail({
      subject: 'An agent wants to email you',
      heading: 'Allow emails from this agent?',
      description: (agent ?? 'An agent') + ' would like to email you updates and check whether its messages were delivered. Match this request ID before approving. Request ID ' + request.request_id,
      approval: agent && event.approval_code ? {
        instruction: instruction + ' You can also use the confirmation link below.',
        code: event.approval_code,
      } : undefined,
      actionLabel: 'Open confirmation', actionUrl,
      note: 'Approve within 15 minutes. If you didn’t ask to connect an agent, ignore this email.',
    });
    try {
      await this.io.mail(request.email, mail, event.sk);
    } catch (error) {
      await this.store.write([{ put: { ...claimed, lease_until: 0 }, if: claimed.rev }]);
      throw error;
    }
    await this.store.write([del(claimed)]);
  }
  private async current(
    postId: string,
    channelId: string,
    userId: string,
    subscription: string,
  ): Promise<Item | undefined> {
    const [post, channel, sub] = await Promise.all([
      this.store.get('post:' + postId, 'meta'),
      this.store.get('channel:' + channelId, 'meta'),
      this.store.get('channel:' + channelId, 'sub:' + userId),
    ]);
    if (
      !post ||
      !channel ||
      !sub ||
      sub.status !== 'active' ||
      sub.id !== subscription ||
      sub.created_at > post.created_at ||
      post.channel_id !== channel.id ||
      (channel.purpose === 'personal_inbox' && channel.owner_id !== userId) ||
      (post.personal_recipient_id && post.personal_recipient_id !== userId) ||
      ((channel.purpose === 'approved_recipient' || post.approved_key_id) &&
        !await stillApproved(this.store, post, channel, sub)) ||
      sub.workspace_id !== channel.workspace_id ||
      post.workspace_id !== channel.workspace_id
    )
      return;
    if (post.personal_recipient_id &&
        sub.email !== await personalDestination(this.store, post.agent_id, post.personal_recipient_id)) return;
    return { post, channel, sub };
  }
  private async recipient(job: Extract<Job, { kind: 'recipient' }>) {
    const item = await this.current(job.post, job.channel, job.user, job.subscription);
    if (!item) {
      const existing = await this.store.get('post:' + job.post, 'delivery:' + digest(job.subscription));
      if (existing)
        await mark(this.store, [receipt(job.post, job.subscription)], 'suppressed', this.io.now());
      return;
    }
    const { sub, post } = item,
      id = job.post + ':' + sub.id;
    if (sub.push && !post.personal_recipient_id && !post.approved_key_id)
      await this.once('push:' + id, post.workspace_id, 'push', () => this.io.push(job.user, job.post));
    if (sub.frequency === 'none' || (await this.store.get(suppressKey(sub.email), 'meta'))) {
      await mark(this.store, [receipt(post.id, sub.id)], 'suppressed', this.io.now());
      return;
    }
    const thread = await outboundThread(this.store, post, item.channel, sub);
    if (thread === false) {
      await mark(this.store, itemReceipts([item]), 'suppressed', this.io.now());
      return;
    }
    if (sub.frequency === 'instant') {
      await this.report('instant:' + id, [item], 'instant', thread);
      return;
    }
    if (sub.frequency !== 'daily' && sub.frequency !== 'weekly') return;
    await mark(this.store, itemReceipts([item]), 'scheduled', this.io.now());
    const seenPk = 'digest-entry:' + digest(id);
    await atomic(async () => {
      if (await this.store.get(seenPk, 'meta')) return;
      const time = this.io.now(),
        due = nextDigest(time, sub.frequency, sub.timezone || 'UTC');
      const bucket = digest(
        [sub.subscriber_id, post.workspace_id, sub.frequency, sub.timezone, due].join('|'),
      );
      const dueKey = iso(due) + ':' + bucket,
        duePk = 'due:' + this.shard(bucket);
      // Every writer guards the bucket record, including against the consumer
      // deleting its final page. The transaction leaves no unscheduled entries.
      const schedule = await this.store.get(duePk, dueKey);
      await this.store.write([
        { put: { pk: seenPk, sk: 'meta', ttl: lifetime(time, 35) }, if: 'absent' },
        {
          put: {
            pk: 'digest:' + bucket,
            sk: 'item:' + post.created_at + ':' + post.id,
            post: post.id,
            channel: post.channel_id,
            user: sub.subscriber_id,
            subscription: sub.id,
            frequency: sub.frequency,
            ttl: lifetime(time, 35),
          },
          if: 'absent',
        },
        { put: { pk: duePk, sk: dueKey, bucket }, if: revision(schedule) },
      ]);
    });
  }
  private shard(bucket: string) {
    return parseInt(bucket.slice(0, 2), 16) % shardCount;
  }
  private async digestMail(bucket: string, dueKey: string) {
    if (dueKey > iso(this.io.now()) + '~') return;
    const schedule = await this.store.get('due:' + this.shard(bucket), dueKey);
    if (!schedule) return;
    const entries = await this.store.query('digest:' + bucket, { prefix: 'item:', limit: batch });
    const valid = (
      await Promise.all(
        entries.items.map(async (ref) => {
          const item = await this.current(ref.post, ref.channel, ref.user, ref.subscription);
          if (item && item.sub.frequency === ref.frequency) return item;
          await mark(this.store, [receipt(ref.post, ref.subscription)], 'suppressed', this.io.now());
          return undefined;
        }),
      )
    ).filter((item): item is Item => !!item);
    if (valid.length) {
      const { sub, post } = valid[0],
        id = 'digest:' + bucket + ':' + digest(entries.items.map((r) => r.sk).join('|'));
      if (await this.store.get(suppressKey(sub.email), 'meta'))
        await mark(this.store, itemReceipts(valid), 'suppressed', this.io.now());
      else await this.report(id, valid, sub.frequency);
    }
    const ops = entries.items.map(del);
    if (!entries.next) ops.push(del(schedule));
    if (ops.length) await this.store.write(ops);
    if (entries.next) await this.io.enqueue([{ kind: 'digest', bucket, dueKey }]);
  }
  private async report(id: string, items: Item[], frequency: string, thread?: ThreadHeaders) {
    const refs = itemReceipts(items),
      now = this.io.now();
    let outcome: Status | undefined;
    try {
      const result = await this.once(
        id,
        items[0].post.workspace_id,
        'email',
        async () => {
          const url = await this.unsubscribe(items.map((i) => i.sub));
          const mailKey = digest(id);
          // SES can emit feedback before SendEmail returns.
          await saveCorrelation(this.store, mailKey, refs, now, this.io.simulated ?? true);
          const token = frequency === 'instant' && items.length === 1 && process.env.SES_FROM
            ? await issueChecklist(this.store, items[0], process.env.SES_FROM) : undefined;
          const ack = await this.io.mail(items[0].sub.email, formatMail(items, frequency, url, thread, token), id);
          if (thread && ack?.messageId) await recordThreadSend(this.store, items[0].post, ack.messageId, now);
          if (ack?.messageId)
            await saveCorrelation(this.store, digest(ack.messageId), refs, now, this.io.simulated ?? true);
          outcome = ack?.status ?? 'simulated';
          await mark(this.store, refs, outcome, now);
        },
        [...new Set(items.map((i) => String(i.post.agent_id ?? '')).filter(Boolean))],
      );
      if (result === 'quota') await mark(this.store, refs, 'quota', now);
    } catch (error) {
      await mark(this.store, refs, 'failed', now);
      throw error;
    }
  }
  private async unsubscribe(subs: Row[]) {
    const token = randomBytes(24).toString('base64url');
    const list = [
      ...new Map(
        subs.map((s) => [
          s.id,
          { channel: s.channel_id, user: s.subscriber_id, id: s.id, created: s.created_at },
        ]),
      ).values(),
    ];
    await this.store.write([
      {
        put: {
          pk: 'unsubscribe:' + digest(token),
          sk: 'meta',
          subscriptions: list,
          ttl: lifetime(this.io.now(), 180),
        },
        if: 'absent',
      },
    ]);
    return origin() + '/api/unsubscribe/' + token;
  }
  private async once(
    id: string,
    workspace: string,
    method: 'email' | 'push',
    send: () => Promise<void>,
    agentIds: string[] = [],
  ) {
    const now = this.io.now(),
      pk = 'delivery:' + digest(id);
    const claim = await atomic(async () => {
      const old = await this.store.get(pk, 'meta');
      if (old?.status === 'quota') return 'quota';
      if (old?.status === 'sent') return false;
      if (old?.lease > now) throw new Error('Delivery in progress');
      const ws = await this.store.get('workspace:' + workspace, 'meta');
      if (!ws || ws.status === 'deleting') return false;
      const ops: Op[] = [];
      const ttl = lifetime(now, 35);
      if (method === 'email' && !old?.charged) {
        const sk = 'email-count:' + iso(now).slice(0, 7);
        const counter = await this.store.get(ws.pk, sk);
        const count = Number(counter?.count ?? 0);
        const caps = await Promise.all(agentIds.map((agent) => this.store.get('agent:' + agent, sk)));
        const configured = Number(process.env.MONTHLY_AGENT_EMAIL_LIMIT ?? 3000);
        const agentLimit = Number.isSafeInteger(configured) && configured >= 0 ? configured : 3000;
        if (
          count >= (ws.limits?.monthly_emails ?? defaultLimits().monthly_emails) ||
          caps.some((r) => (r?.count ?? 0) >= agentLimit) ||
          (agentLimit === 0 && agentIds.length)
        ) {
          await this.store.write([
            { put: { pk, sk: 'meta', status: 'quota', ttl }, if: revision(old) },
            {
              put: { pk: ws.pk, sk: 'delivery:' + iso(now) + ':' + digest(id), status: 'quota', method, ttl },
            },
          ]);
          return 'quota';
        }
        for (let n = 0; n < caps.length; n++)
          ops.push({
            put: { pk: 'agent:' + agentIds[n], sk, count: (caps[n]?.count ?? 0) + 1, ttl: lifetime(now, 65) },
            if: revision(caps[n]),
          });
        ops.push({ put: { pk: ws.pk, sk, count: count + 1, ttl: lifetime(now, 65) }, if: revision(counter) });
      }
      ops.push({
        put: { pk, sk: 'meta', status: 'sending', charged: method === 'email', lease: now + 90_000, ttl },
        if: revision(old),
      });
      await this.store.write(ops);
      return true;
    });
    if (claim === 'quota') return 'quota';
    if (!claim) return;
    const state = (await this.store.get(pk, 'meta'))!;
    try {
      await send();
      await this.store.write([
        { put: { ...state, status: 'sent', lease: 0 }, if: state.rev },
        {
          put: {
            pk: 'workspace:' + workspace,
            sk: 'delivery:' + iso(now) + ':' + digest(id),
            status: 'sent',
            method,
            ttl: lifetime(now, 35),
          },
        },
      ]);
    } catch (error) {
      await this.store.write([{ put: { ...state, status: 'retry', lease: 0 }, if: state.rev }]);
      throw error;
    }
  }
}
