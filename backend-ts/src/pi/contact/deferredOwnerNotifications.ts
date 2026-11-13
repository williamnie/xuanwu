import type { RunnerDatabase } from "../../db/database.ts";
import { getPiNotificationIntent, updatePiNotificationIntent, type PiNotificationIntent } from "../../db/repositories/pi/notificationIntents.ts";
import { hasScheduledOwnerBrief, isLaterOwnerDay, ownerNotificationCount, ownerNotificationHold } from "../../notifications/ownerNotificationPolicy.ts";
import { notificationPayload } from "../../notifications/notificationSubjects.ts";
import { queueExistingNotificationIntent } from "../../notifications/unifiedNotificationPipeline.routing.ts";
import { quietResumeAt, urgentSeverity } from "../../notifications/unifiedNotificationPipeline.presentation.ts";
import { cleanString, objectValue } from "../../util/values.ts";
import { contactRoute, readContactSettings } from "./contactSettings.ts";
import { coveredContactIntentIDs } from "./contactDelivery.ts";
import { readUserSchedule } from "./userSchedule.ts";
import { getPendingDecision } from "./pendingDecisions.ts";

/** 无简报/工作日出口时按用户自然日恢复原 intent，保留原目标和幂等责任。 */
export function resumeDeferredOwnerNotifications(db: RunnerDatabase, now = new Date()): number {
  return db.transaction(() => {
    const settings = readContactSettings(db);
    const target = contactRoute(settings);
    if (!target) return 0;
    if (settings.daily_limit !== null && ownerNotificationCount(db, now) >= settings.daily_limit) return 0;
    const schedule = readUserSchedule(db);
    const pending = db.sqlite.query<PiNotificationIntent, [string, string]>(`
      select * from pi_notification_intents where state='aggregated' and sent_outbox_id=0
        and target_channel=? and target_chat_id=? order by created_at,id
    `).all(target.channel, target.chatID || "");
    const covered = coveredContactIntentIDs(db);
    // 暂存的补发汇总也持有成员责任；不能同时恢复原消息和包含它的汇总。
    const ids = new Set(pending.map(intent => intent.id));
    for (const parent of pending) {
      const members = notificationPayload(parent).covered_intent_ids;
      if (Array.isArray(members)) for (const id of members) if (typeof id === "string" && id !== parent.id && ids.has(id)) covered.add(id);
    }
    let resumed = 0;
    for (const original of pending) {
      if (resumed >= 100 || covered.has(original.id)) continue;
      const capFallback = original.error === "daily_cap_reached" && !hasScheduledOwnerBrief(schedule);
      const noShiftFallback = original.error === "off_duty" && (schedule.workdays.length === 0 || original.flush_after_at === "");
      if (!capFallback && !noShiftFallback) continue;
      const payload = notificationPayload(original);
      const heldAt = cleanString(payload.owner_held_at) || original.created_at;
      if (!isLaterOwnerDay(heldAt, now, schedule.timezone)) continue;
      if (ownerNotificationHold(db, { ...target, kind: original.kind, severity: original.severity, now, heldAt })) continue;
      if (!original.requires_user && !urgentSeverity(original.severity) && quietResumeAt(db, original.project_id, now) !== "") continue;
      const current = getPiNotificationIntent(db, original.id);
      if (!current || current.state !== "aggregated" || current.sent_outbox_id > 0) continue;
      const intent = updatePiNotificationIntent(db, current.id, {
        state: "ready", decision: "send_now", error: "", flush_after_at: "", ready_at: now.toISOString(),
        payload_json: { ...payload, owner_held_at: heldAt }
      });
      const envelope = objectValue(payload.agent_communication);
      // 老版本暂存卡片没有 content_seed，优先从真实待决事项恢复可读内容及审批引用。
      const actionID = cleanString(payload.action_id);
      const action = ["pi_action_pending", "pi_needs_user"].includes(intent.kind) && actionID ? getPendingDecision(db, `pi_action:${actionID}`) : null;
      queueExistingNotificationIntent(db, {
        intent, now, route: { channel: intent.target_channel, chatID: intent.target_chat_id, threadID: intent.target_thread_id, messageID: intent.target_message_id },
        content: cleanString(envelope.content_seed) || cleanString(payload.content) || action?.summary || intent.summary,
        approvalActionID: cleanString(envelope.approval_action_id) || (action ? `pi_action:${actionID}` : ""),
        notificationID: cleanString(envelope.notification_id) || intent.idempotency_key,
        notificationType: cleanString(envelope.notification_type) || intent.kind
      });
      resumed++;
    }
    return resumed;
  }).immediate();
}
