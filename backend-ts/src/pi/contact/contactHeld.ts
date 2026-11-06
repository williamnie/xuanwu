/**
 * 作息外暂存的联系意图（从 contactDelivery.ts 拆出）：已覆盖的意图、列出、标记已告知、到点补发。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import {
  createPiNotificationIntent,
  getPiNotificationIntent,
  listPiNotificationIntents,
  updatePiNotificationIntent,
  type PiNotificationIntent
} from "../../db/repositories/pi/notificationIntents.ts";
import { queueNotificationOutbox } from "../../notifications/notificationOutbox.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString, objectValue } from "../../util/values.ts";
import { bypassOwnerPolicy, ownerNotificationCount, ownerNotificationHold } from "../../notifications/ownerNotificationPolicy.ts";
import { notificationPayload, notificationSubjects } from "../../notifications/notificationSubjects.ts";
import { contactRoute, readContactSettings, type ContactSettings } from "./contactSettings.ts";
import { findValidContactRef } from "./contactRefs.ts";
import { getPendingDecision } from "./pendingDecisions.ts";
import { isOnDuty, readUserSchedule, type UserSchedule } from "./userSchedule.ts";
import type { HeldFlushResult } from "./contactDelivery.ts";
import { DAILY_CAP_ERROR, HELD_CONTACT_KINDS, HELD_LIST_MAX, outboxReceipt, payloadOf, reconcileContactDeliveries, sendContactMessage } from "./contactDelivery.ts";

/** 在途汇总已经承担这些成员的发送；失败才释放，unknown 不能另发。 */
export function coveredContactIntentIDs(db: RunnerDatabase): Set<string> {
  const rows = db.sqlite.query<{ id: string }, []>(`
    select distinct member.id
    from pi_notification_intents parent join sync_outbox o on o.id=parent.sent_outbox_id
    join json_each(case when json_valid(parent.payload_json) then
      case when json_type(parent.payload_json,'$.covered_intent_ids')='array'
        then json_extract(parent.payload_json,'$.covered_intent_ids') else '[]' end else '[]' end) snapshot
    join pi_notification_intents member on member.id=snapshot.value
      and member.state='aggregated' and member.target_channel=parent.target_channel
      and member.target_chat_id=parent.target_chat_id
    where parent.sent_outbox_id>0 and (o.status<>'failed' or o.provider_request_ref<>'')
  `).all();
  return new Set(rows.map(row => row.id));
}

/** 攒着（值守或超上限）、还没告知用户的联系我内容。 */
export function listHeldContactIntents(db: RunnerDatabase): PiNotificationIntent[] {
  const target = contactRoute(readContactSettings(db));
  if (!target) return [];
  const covered = coveredContactIntentIDs(db);
  return listPiNotificationIntents(db, { state: "aggregated" }).filter(intent =>
    HELD_CONTACT_KINDS.includes(intent.kind) && intent.target_channel === target.channel &&
    intent.target_chat_id === target.chatID && !covered.has(intent.id));
}

/** 只结算成功汇总正文中的快照成员，不把后来新来的内容或别的目标吞掉。 */
export function markHeldAsInformed(db: RunnerDatabase, outboxID: number, now: Date, reason: string): number {
  if (outboxID <= 0 || outboxReceipt(db, outboxID)?.status !== "sent") return 0;
  const parents = db.sqlite.query<Pick<PiNotificationIntent, "payload_json" | "target_channel" | "target_chat_id">, [number]>(`
    select payload_json,target_channel,target_chat_id from pi_notification_intents
    where sent_outbox_id=? and json_valid(payload_json)
      and json_type(payload_json,'$.covered_intent_ids')='array'
  `).all(outboxID);
  let count = 0;
  for (const parent of parents) {
    const ids = payloadOf(parent).covered_intent_ids;
    if (!Array.isArray(ids)) continue;
    for (const id of new Set(ids.map(cleanString).filter(Boolean))) {
      const intent = getPiNotificationIntent(db, id);
      if (!intent || intent.state !== "aggregated" || intent.target_channel !== parent.target_channel || intent.target_chat_id !== parent.target_chat_id) continue;
      // snapshot 成员按主键 CAS；不扫描或重写其他待发消息。
      const updated = db.sqlite.run(`update pi_notification_intents
        set error=?,sent_at=?,sent_outbox_id=?,state='sent',updated_at=?
        where id=? and state='aggregated' and target_channel=? and target_chat_id=?`,
        [reason, now.toISOString(), outboxID, now.toISOString(), id, parent.target_channel, parent.target_chat_id]);
      count += updated.changes;
    }
  }
  return count;
}

/**
 * 4.3 下班转上班：只补发未被真实送达快照覆盖的值守内容。
 * 本函数不处理超限内容；它们由简报或无简报时的次日恢复阶段统一负责，避免双发。
 */
export function flushHeldContactIntents(
  db: RunnerDatabase,
  options: { now?: Date; morningBriefSentToday?: (now: Date) => boolean } = {}
): HeldFlushResult {
  const now = options.now ?? new Date();
  const informed = reconcileContactDeliveries(db, now);
  return db.transaction(() => {
    if (!isOnDuty(readUserSchedule(db), now)) return { held: 0, informed, sent: false };
    const due = listHeldContactIntents(db).filter(intent => intent.error !== DAILY_CAP_ERROR && intent.flush_after_at !== "" && Date.parse(intent.flush_after_at) <= now.getTime());
    if (due.length === 0) return { held: 0, informed, sent: false };
    const snapshot = heldSummary(db, due, now);
    if (snapshot.text === "") return { held: due.length, informed, sent: false };
    const result = sendContactMessage(db, {
      kind: "pending_digest", text: snapshot.text,
      idempotencyKey: `held_flush:${snapshot.covered.join(",")}`,
      summary: "下班期间攒下的",
      payload: { covered_intent_ids: snapshot.covered, notification_subjects: snapshot.subjects, held_flush: true },
      now
    });
    return { held: due.length, informed, sent: result.status === "sent" };
  }).immediate();
}

export function heldSummary(db: RunnerDatabase, intents: PiNotificationIntent[], now: Date) {
  const notices = intents.filter(intent => intent.kind === "pi_user_notice").slice(0, HELD_LIST_MAX);
  const digests = intents.filter(intent => intent.kind === "pending_digest").slice(0, 1);
  const refs = [...new Set(digests.flatMap(intent => notificationSubjects(intent.kind, payloadOf(intent))))];
  const pending = refs.flatMap(ref => {
    const decision = getPendingDecision(db, ref);
    const short = findValidContactRef(db, ref, now);
    return decision && short ? [{ ref, line: `#${short.short_no} ${decision.summary}` }] : [];
  });
  const subjects = pending.map(item => item.ref);
  const shown = new Set(subjects);
  const covered = [...notices.map(intent => intent.id), ...digests.filter(intent => {
    const members = notificationSubjects(intent.kind, payloadOf(intent));
    return members.length > 0 && members.every(ref => shown.has(ref) || !getPendingDecision(db, ref));
  }).map(intent => intent.id)].sort();
  const sections: string[] = [];
  if (notices.length) sections.push([`下班期间 Pi 找过你 ${notices.length} 次：`, ...notices.map(intent => `- ${cleanString(payloadOf(intent).content)}`)].join("\n"));
  if (pending.length) sections.push([`有 ${pending.length} 件事等你决定：`, "", ...pending.flatMap(item => [item.line, ""]),
    readContactSettings(db).user_id ? "回复「批准 编号」「驳回 编号」「已处理 编号」，或「批准 编号 以后自动」。" : "请到网页待我处理确认；绑定本人后可在这里回复批准编号。"].join("\n").trim());
  return { text: sections.length ? [`下班期间攒下的：`, ...sections].join("\n\n") : "", covered, subjects };
}
