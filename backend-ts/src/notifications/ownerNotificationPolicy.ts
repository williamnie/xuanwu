import type { RunnerDatabase } from "../db/database.ts";
import { isContactRoute, readContactSettings } from "../pi/contact/contactSettings.ts";
import { isOnDuty, nextWorkStart, readUserSchedule, localDateKey, todayAt, type UserSchedule } from "../pi/contact/userSchedule.ts";
import { zonedDayStart } from "../pi/actions/inboxAutonomySettings.ts";

// 用户指定时刻、简报出口和确定性关键告警不是普通主动消息；也不占用 notify_user 的紧急次数。
export function bypassOwnerPolicy(kind: string, severity = ""): boolean {
  return ["brief", "contact_test", "reminder_due", "guardian_alert", "guardian_alert_notification"].includes(kind) || severity === "urgent";
}

export function hasScheduledOwnerBrief(schedule: UserSchedule): boolean {
  return schedule.workdays.length > 0 && (schedule.morning_brief !== null || schedule.evening_brief !== null);
}

export function isLaterOwnerDay(heldAt: string | undefined, now: Date, timezone: string): boolean {
  return Boolean(heldAt && Number.isFinite(Date.parse(heldAt)) && localDateKey(new Date(heldAt), timezone) < localDateKey(now, timezone));
}

function nextOwnerDay(now: Date, timezone: string): string {
  // 从本地零点跨到次日本地中午再取零点，避免夏令时日期只有 23 / 25 小时。
  return todayAt(new Date(todayAt(now, timezone, "00:00").getTime() + 36 * 60 * 60_000), timezone, "00:00").toISOString();
}

/** 含在途预留，避免多个生产者同时耗用最后一个名额；unknown 保留名额，不当作已送达。 */
export function ownerNotificationCount(db: RunnerDatabase, now: Date): number {
  const settings = readContactSettings(db);
  const schedule = readUserSchedule(db);
  return db.sqlite.query<{ n: number }, [string, string, string, string]>(`
    select count(distinct o.id) as n from pi_notification_intents i join sync_outbox o on o.id=i.sent_outbox_id
    where i.target_channel=? and i.target_chat_id=? and (o.status<>'failed' or o.provider_request_ref<>'')
      and i.kind not in ('brief','contact_test','reminder_due','guardian_alert','guardian_alert_notification')
      and not exists (select 1 from pi_notification_intents parent where parent.sent_outbox_id=o.id
        and (parent.kind in ('brief','contact_test','reminder_due','guardian_alert','guardian_alert_notification') or parent.severity='urgent'))
      and i.severity<>'urgent' and julianday(i.sent_at)>=julianday(?) and julianday(i.sent_at)<=julianday(?)
  `).get(settings.channel, settings.chat_id, zonedDayStart(now, schedule.timezone).toISOString(), now.toISOString())?.n ?? 0;
}

export function ownerNotificationHold(db: RunnerDatabase, input: {
  kind: string; severity?: string; channel: string; chatID?: string; now: Date; checkCap?: boolean; heldAt?: string;
}): { reason: string; until: string } | null {
  const settings = readContactSettings(db);
  if (!isContactRoute(settings, input) || bypassOwnerPolicy(input.kind, input.severity)) return null;
  const schedule = readUserSchedule(db);
  const pending = input.kind === "pending_digest" || input.kind === "pi_action_pending" || input.kind === "pi_needs_user";
  const holdOffDuty = pending ? schedule.off_duty.hold_pending_digest : schedule.off_duty.hold_notices;
  // 有简报时汇总告知；没有自动出口则在次日重新按额度及有效作息检查。
  if (input.checkCap !== false && settings.daily_limit !== null && ownerNotificationCount(db, input.now) >= settings.daily_limit) {
    return { reason: "daily_cap_reached", until: hasScheduledOwnerBrief(schedule) ? "" : nextOwnerDay(input.now, schedule.timezone) };
  }
  if (holdOffDuty && !isOnDuty(schedule, input.now)) {
    const shift = nextWorkStart(schedule, input.now);
    if (shift) return { reason: "off_duty", until: shift };
    if (!isLaterOwnerDay(input.heldAt, input.now, schedule.timezone)) return { reason: "off_duty", until: nextOwnerDay(input.now, schedule.timezone) };
  }
  return null;
}
