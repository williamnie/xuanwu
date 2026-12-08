/**
 * ADR-XW-0103 §6.2：卡片没人理、用户也没动手，2 小时后提醒一次；对方又来催就马上提醒。
 * 一件事只单独提醒一次，同时到点的合成一条；之后进晚报的「可能忘了」。不因超时关卡，也不因此自动执行。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { bt } from "../../i18n/text.ts";
import { sendContactMessage } from "../contact/contactDelivery.ts";
import { isOnDuty, readUserSchedule } from "../contact/userSchedule.ts";
import { askedAgainSince, listOpenMatters, ownWorkOn, repliedSince, type OpenMatter } from "./openMatters.ts";

export const BACKSTOP_REMINDED_EVENT = "backstop.reminded";
export const REMIND_AFTER_MS = 2 * 3_600_000;
/** 刚出卡 15 分钟内同一段聊天延续不算「又来催了」，避免 4 分钟就弹催促噪音。 */
export const ASKED_AGAIN_MIN_AGE_MS = 15 * 60_000;
/** 更早的交给简报，不在上线或重启后翻旧账。 */
const REMIND_WITHIN_MS = 24 * 3_600_000;
const LINES_MAX = 5;

/** 还没人管的事：用户没在会话里说过话，也没在自己的会话里动手。 */
export function untouchedMatters(db: RunnerDatabase, now: Date, withinDays = 3): OpenMatter[] {
  return listOpenMatters(db, now, withinDays).filter((item) => !repliedSince(db, item, now) && !ownWorkOn(db, item, now));
}

export function remindUntouchedMatters(db: RunnerDatabase, now = new Date()): number {
  if (!isOnDuty(readUserSchedule(db), now)) return 0;
  const lastBrief = db.sqlite.query<{ at: string | null }, []>("select max(created_at) as at from pi_briefs where kind in ('morning','evening')").get()?.at ?? "";
  const due = untouchedMatters(db, now, 1).flatMap((item) => {
    const age = now.getTime() - Date.parse(item.created_at);
    if (age > REMIND_WITHIN_MS || reminded(db, item.ref)) return [];
    if (age >= ASKED_AGAIN_MIN_AGE_MS && askedAgainSince(db, item)) return [{ item, again: true }];
    // 简报里刚说过的，不再单独说。
    return age >= REMIND_AFTER_MS && !(lastBrief && Date.parse(lastBrief) > Date.parse(item.created_at)) ? [{ item, again: false }] : [];
  });
  if (due.length === 0) return 0;
  const lines = due.slice(0, LINES_MAX).map(({ item, again }) => bt(again ? "b.pi.backstop.again" : "b.pi.backstop.line", { who: item.who, title: item.title }));
  if (due.length > LINES_MAX) lines.push(bt("b.pi.backstop.more", { count: due.length - LINES_MAX }));
  const result = sendContactMessage(db, {
    kind: "pi_user_notice", idempotencyKey: `backstop:${due.map(({ item }) => item.ref).join(",")}`, now,
    text: [bt(due.length === 1 ? "b.pi.backstop.one" : "b.pi.backstop.many", { count: due.length }), ...lines].join("\n"),
    payload: { source: "backstop", refs: due.map(({ item }) => item.ref) }
  });
  if (result.status === "not_configured") return 0;
  for (const { item, again } of due) createPiActionEvent(db, { action_id: `backstop:${item.ref}`, actor: "pi", event_type: BACKSTOP_REMINDED_EVENT,
    reason: again ? "asked_again" : "no_action", payload_json: JSON.stringify({ ref: item.ref, created_at: item.created_at }) });
  return due.length;
}

function reminded(db: RunnerDatabase, ref: string): boolean {
  return Boolean(db.sqlite.query("select 1 from pi_action_events where action_id=? and event_type=? limit 1").get(`backstop:${ref}`, BACKSTOP_REMINDED_EVENT));
}
