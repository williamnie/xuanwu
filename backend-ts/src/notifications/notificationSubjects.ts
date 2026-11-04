import type { RunnerDatabase } from "../db/database.ts";
import { type PiNotificationIntent } from "../db/repositories/pi/notificationIntents.ts";
import { cleanString, objectValue } from "../util/values.ts";

type Target = { channel: string; chatID?: string; threadID?: string; messageID?: string };
export function notificationTargetKey(target: Target): string {
  return target.chatID ? `chat:${target.chatID}` : target.threadID ? `thread:${target.threadID}` : `message:${target.messageID || ""}`;
}
function targetOf(intent: PiNotificationIntent): Target {
  return { channel: intent.target_channel, chatID: intent.target_chat_id, threadID: intent.target_thread_id, messageID: intent.target_message_id };
}

export function notificationPayload(intent: Pick<PiNotificationIntent, "payload_json">): Record<string, unknown> {
  try { return objectValue(JSON.parse(intent.payload_json || "{}")); } catch { return {}; }
}

/** 短号只用于引用；发送责任属于事项和目标，卡片与汇总共用同一判定。调用方必须在 IMMEDIATE 事务中检查并入队。 */
export function notificationSubjects(kind: string, payload: Record<string, unknown>): string[] {
  const explicit = Array.isArray(payload.notification_subjects) ? payload.notification_subjects.map(cleanString).filter(Boolean) : [];
  if (["pi_action_pending", "pi_needs_user"].includes(kind) && cleanString(payload.action_id)) explicit.push(`pi_action:${cleanString(payload.action_id)}`);
  if (kind === "pending_digest" && Array.isArray(payload.refs)) {
    explicit.push(...payload.refs.map(ref => cleanString(objectValue(ref).action_id)).filter(Boolean));
  }
  return [...new Set(explicit)];
}

export function notificationOwnsDelivery(db: RunnerDatabase, intent: PiNotificationIntent, depth = 0): boolean {
  if (intent.sent_outbox_id > 0) {
    const row = db.sqlite.query<{ status: string; provider_request_ref: string }, [number]>(
      "select status, provider_request_ref from sync_outbox where id=?"
    ).get(intent.sent_outbox_id);
    // unknown 不能重发；只有明确失败且无提供方回执时才让另一种展示方式接管。
    return Boolean(row && (row.status !== "failed" || row.provider_request_ref !== ""));
  }
  if (intent.state === "agent_covered" && depth < 4) {
    return intentsForTarget(db, targetOf(intent)).some(parent => {
      const ids = notificationPayload(parent).intent_ids;
      return parent.id !== intent.id && Array.isArray(ids) && ids.includes(intent.id) &&
        parent.target_channel === intent.target_channel && notificationTargetKey(targetOf(parent)) === notificationTargetKey(targetOf(intent)) &&
        notificationOwnsDelivery(db, parent, depth + 1);
    });
  }
  return ["ready", "agent_pending", "aggregated", "queued"].includes(intent.state);
}

export function claimedNotificationSubjects(db: RunnerDatabase, target: Target, exceptIntentID = ""): Set<string> {
  const claimed = new Set<string>();
  for (const intent of intentsForTarget(db, target)) {
    if (intent.id === exceptIntentID || intent.target_channel !== target.channel || notificationTargetKey(targetOf(intent)) !== notificationTargetKey(target)) continue;
    if (!notificationOwnsDelivery(db, intent)) continue;
    for (const ref of notificationSubjects(intent.kind, notificationPayload(intent))) claimed.add(ref);
  }
  return claimed;
}

export function claimedNotification(db: RunnerDatabase, target: Target, subjects: string[]): PiNotificationIntent | null {
  return intentsForTarget(db, target).find(intent =>
    intent.target_channel === target.channel && notificationTargetKey(targetOf(intent)) === notificationTargetKey(target) &&
    notificationOwnsDelivery(db, intent) && notificationSubjects(intent.kind, notificationPayload(intent)).some(ref => subjects.includes(ref))
  ) ?? null;
}

/** 明确失败后产生新幂等键；未知或仍在重试的投递不释放责任。 */
export function failedNotificationGeneration(db: RunnerDatabase, target: Target): number {
  return db.sqlite.query<{ n: number }, [string, string]>(`
    select count(*) as n from pi_notification_intents i join sync_outbox o on o.id=i.sent_outbox_id
    where i.target_channel=? and i.target_chat_id=? and o.status='failed' and o.provider_request_ref=''
  `).get(target.channel, target.chatID || "")?.n ?? 0;
}

function intentsForTarget(db: RunnerDatabase, target: Target): PiNotificationIntent[] {
  const where = target.chatID ? "target_chat_id=?" : target.threadID
    ? "target_chat_id='' and target_thread_id=?" : "target_chat_id='' and target_thread_id='' and target_message_id=?";
  return db.sqlite.query<PiNotificationIntent, [string, string]>(
    `select * from pi_notification_intents where target_channel=? and ${where}`
  ).all(target.channel, target.chatID || target.threadID || target.messageID || "");
}
