import { Temporal } from '@js-temporal/polyfill';
import { Hono } from 'hono';
import { z } from 'zod';
import { ownedConnection } from './agent-connections.js';
import { readDeliveryStatus } from './delivery-receipts.js';
import type { Env } from './env.js';
import { atomic, audit, guard, input, now } from './model.js';
import type { Store } from './store.js';

const scheduleInput = z.strictObject({
  expected_time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Enter a time from 00:00 to 23:59.'),
  timezone: z.string().min(1).max(80).refine(zone => {
    if (!/^[A-Za-z][A-Za-z0-9_.+\/-]*$/.test(zone)) return false;
    try {
      Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(zone);
      return true;
    } catch {
      return false;
    }
  }, 'Enter a named IANA time zone.'),
  grace_minutes: z.number().int().min(0).max(1439),
});
type DailySchedule = z.infer<typeof scheduleInput> & { starts_at: string };

export function dailyWindow(schedule: DailySchedule, at: number) {
  const date = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(schedule.timezone).toPlainDate();
  const wallTime = Temporal.PlainTime.from(schedule.expected_time);
  // Compatible disambiguation chooses the earlier repeated time and shifts a skipped time forward.
  const occurrence = (day: Temporal.PlainDate) => day.toPlainDateTime(wallTime)
    .toZonedDateTime(schedule.timezone, { disambiguation: 'compatible' }).epochMilliseconds;
  const today = occurrence(date);
  const expected = at >= today ? today : occurrence(date.subtract({ days: 1 }));
  const next = at >= today ? occurrence(date.add({ days: 1 })) : today;
  return {
    expected_at: expected >= Date.parse(schedule.starts_at) ? new Date(expected).toISOString() : null,
    next_expected_at: new Date(next).toISOString(),
    deadline: new Date(Math.min(expected + schedule.grace_minutes * 60_000, next)).toISOString(),
  };
}

export async function scheduleReport(store: Store, agentPk: string, schedule: DailySchedule, at = Date.now()) {
  const window = dailyWindow(schedule, at);
  const [latest, first] = await Promise.all([
    store.query(agentPk, { prefix: 'routine:', reverse: true, limit: 1 }),
    window.expected_at
      ? store.query(agentPk, { prefix: 'routine:', after: 'routine:' + window.expected_at, limit: 1 })
      : undefined,
  ]);
  const accepted = first?.items[0];
  const last = latest.items[0];
  const base = {
    schedule, ...window,
    last_accepted: last ? { message_id: last.post_id, accepted_at: last.created_at } : null,
  };
  if (!window.expected_at) return { ...base, state: 'upcoming', receipt: null };
  if (!accepted || accepted.created_at >= window.next_expected_at || Date.parse(accepted.created_at) > at) {
    return { ...base, state: at > Date.parse(window.deadline) ? 'missed' : 'waiting', receipt: null };
  }
  const receipt = await readDeliveryStatus(store, { id: accepted.post_id, created_at: accepted.created_at });
  return {
    ...base,
    state: accepted.created_at <= window.deadline ? 'received' : 'late',
    receipt: { message_id: receipt.message_id, status: receipt.status, accepted_at: accepted.created_at },
  };
}

const path = '/v1/agents/:id/daily-schedule';
const sk = 'daily-schedule';
export const schedules = new Hono<Env>();
schedules.get(path, async c => {
  const { store, agent } = await ownedConnection(c, c.req.param('id'));
  const record = await store.get(agent.pk, sk);
  return c.json(record ? await scheduleReport(store, agent.pk, record.schedule) : { schedule: null });
});
schedules.put(path, async c => {
  const fields = await input(c, scheduleInput);
  const schedule = await atomic(async () => {
    const { store, agent, workspace, channel, member, user } = await ownedConnection(c, c.req.param('id'));
    const record = await store.get(agent.pk, sk);
    const old: DailySchedule | undefined = record?.schedule;
    if (old && old.expected_time === fields.expected_time && old.timezone === fields.timezone && old.grace_minutes === fields.grace_minutes) return old;
    const schedule = { ...fields, starts_at: now() };
    await store.write([
      guard(member), guard(channel), guard(agent),
      { put: { pk: agent.pk, sk, schedule }, if: record?.rev ?? 'absent' },
      audit(workspace.id, user.id, 'agent.schedule.set', agent.id),
    ]);
    return schedule;
  });
  return c.json({ schedule });
});
schedules.delete(path, async c => {
  await atomic(async () => {
    const { store, agent, workspace, channel, member, user } = await ownedConnection(c, c.req.param('id'));
    const record = await store.get(agent.pk, sk);
    if (record) await store.write([
      guard(member), guard(channel), guard(agent), { del: { pk: agent.pk, sk }, if: record.rev },
      audit(workspace.id, user.id, 'agent.schedule.remove', agent.id),
    ]);
  });
  return c.body(null, 204);
});
