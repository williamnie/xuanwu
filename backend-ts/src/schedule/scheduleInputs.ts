import type { RunnerDatabase } from "../db/database.ts";
import type { AutomationAudit } from "../domain/automation/contracts.ts";
import { readUserTimeZone, validTimeZone } from "../pi/contact/userSchedule.ts";
import { cleanString } from "../util/values.ts";
import { zonedTimeToUtc } from "./cronSchedule.ts";
import { nextCronOccurrence } from "../db/repositories/automationSchedulerCron.ts";
import { bt } from "../i18n/text.ts";

export type ScheduleActor = {
  id: string;
  kind: AutomationAudit["actor_kind"];
  authority: AutomationAudit["gate"]["authority"];
  policy_ref: string;
};

export const USER_SCHEDULE_ACTOR: ScheduleActor = {
  authority: "human_approval", id: "frontend:user", kind: "user", policy_ref: "automation-ui:authenticated-user:v1"
};
export const PI_SCHEDULE_ACTOR: ScheduleActor = {
  authority: "deterministic_policy", id: "pi-action-dispatch", kind: "supervisor", policy_ref: "pi-action-approved-schedule:v1"
};

export class ScheduleInputError extends Error {}

/** 解析用户/PI 给的时间：带时区偏移的按原样；不带偏移的按 timezone 的当地时间理解。 */
export function parseScheduleTime(value: string, timezone: string): string {
  const text = cleanString(value);
  if (!text) throw new ScheduleInputError(bt("b.schedule.scheduleInputs.1"));
  const local = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  const ms = local
    ? zonedTimeToUtc({
      day: Number(local[3]), hour: Number(local[4]), minute: Number(local[5]), month: Number(local[2]),
      second: Number(local[6] ?? 0), weekday: 0, year: Number(local[1])
    }, timezone).getTime()
    : Date.parse(text);
  if (!Number.isFinite(ms)) throw new ScheduleInputError(bt("b.schedule.scheduleInputs.2", { text }));
  return new Date(ms).toISOString();
}

export function scheduleTimeZone(db: RunnerDatabase, value?: string): string {
  const zone = cleanString(value);
  if (zone) {
    if (!validTimeZone(zone)) throw new ScheduleInputError(bt("b.schedule.scheduleInputs.3", { zone }));
    return zone;
  }
  return readUserTimeZone(db).time_zone;
}

export function positive(value: unknown, label: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw new ScheduleInputError(bt("b.schedule.scheduleInputs.4", { label }));
  return id;
}

export function audit(actor: ScheduleActor, id: string, operation: string, now: Date, reason: string): AutomationAudit {
  const nonce = crypto.randomUUID();
  return {
    actor_id: actor.id,
    actor_kind: actor.kind,
    correlation_id: `schedule:${id}:${nonce}`,
    event_id: `automation-event:schedule-${operation.replace(/[^a-zA-Z0-9._-]/g, "-")}:${nonce}`,
    gate: { authority: actor.authority, decision: "allow", policy_ref: actor.policy_ref },
    occurred_at: now.toISOString(),
    reason
  };
}

/** 两次触发至少间隔这么久，防止误配成每分钟触发一次。 */
export const MIN_CRON_INTERVAL_MS = 10 * 60_000;

/** 校验 cron（5 段，按 timezone 当地时间）并返回首次触发时间；周期任务与周期提醒共用。 */
export function planCron(rawExpression: string, timezone: string, now: Date): { expression: string; next_run_at: string } {
  const expression = cleanString(rawExpression).replace(/\s+/g, " ");
  let first: Date | null;
  let second: Date | null;
  try {
    first = nextCronOccurrence(expression, timezone, now);
    second = first && nextCronOccurrence(expression, timezone, first);
  } catch (error) {
    throw new ScheduleInputError(bt("b.schedule.scheduleInputs.5", { message: (error as Error).message }));
  }
  if (!first) throw new ScheduleInputError(bt("b.schedule.scheduleInputs.6"));
  if (second && second.getTime() - first.getTime() < MIN_CRON_INTERVAL_MS) {
    throw new ScheduleInputError(bt("b.schedule.scheduleInputs.7"));
  }
  return { expression, next_run_at: first.toISOString() };
}
