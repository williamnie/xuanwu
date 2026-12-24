import { announceAppMessage } from "../../app/appMessageArrivals.ts";
import { getMatter, ownerStopped } from "../matters/matterStore.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiNotificationIntent, getPiNotificationIntent, type PiNotificationIntent } from "../../db/repositories/pi/notificationIntents.ts";

/**
 * T1：没有 IM 联系渠道、但有 App 设备时，"联系我"消息写进 App 信息流（app_messages，role = xuanwu）。
 * 写进信息流 ≠ 用户已读：intent 只记 state = sent（已进信息流），推送由 appPush 的推送 worker 负责。
 */
export const APP_CONTACT_KIND = "app_contact";
export const APP_CONTACT_MESSAGE_PREFIX = "contact:";

export function appContactMessageID(idempotencyKey: string): string {
  return `${APP_CONTACT_MESSAGE_PREFIX}${idempotencyKey}`;
}

/** App 追问和交付共用同一个事项编号，聊天和推送都按它关联。 */
export function appContactMatterId(messageId: string): number | undefined {
  const id = /^contact:app:matter:(?:ask|delivered):(\d+):/.exec(messageId)?.[1];
  return id ? Number(id) : undefined;
}

/** 已写过返回那条 intent，否则 null。 */
export function findAppContactDelivery(db: RunnerDatabase, idempotencyKey: string): PiNotificationIntent | null {
  const row = db.sqlite.query<{ id: string }, [string, string]>(
    "select id from pi_notification_intents where kind=? and idempotency_key=? limit 1"
  ).get(APP_CONTACT_KIND, idempotencyKey);
  return row ? getPiNotificationIntent(db, row.id) : null;
}

export type AppContactInput = {
  idempotencyKey: string;
  text: string;
  summary: string;
  sourceKind: string;
  urgent?: boolean;
  conversationID?: string;
  issueID?: number;
  projectID?: string;
  sourceEventID?: string;
  payload?: Record<string, unknown>;
  now?: Date;
};

/** 同一事务里写信息流消息和 intent；同一 idempotencyKey 只写一次。调用方负责脱敏。 */
export function deliverAppContactMessage(db: RunnerDatabase, input: AppContactInput): { intent: PiNotificationIntent; messageID: string; duplicate: boolean } {
  const delivered = db.transaction(() => {
    const messageID = appContactMessageID(input.idempotencyKey);
    const existing = findAppContactDelivery(db, input.idempotencyKey);
    if (existing) return { intent: existing, messageID, duplicate: true };
    const at = (input.now ?? new Date()).toISOString();
    db.sqlite.run("insert or ignore into app_messages values(?,?,?,?)", [messageID, "xuanwu", input.text, at]);
    const intent = createPiNotificationIntent(db, {
      kind: APP_CONTACT_KIND, target_channel: "app", state: "sent", decision: "send",
      idempotency_key: input.idempotencyKey, sent_at: at,
      severity: input.urgent ? "urgent" : "info",
      conversation_id: input.conversationID ?? "", issue_id: input.issueID ?? 0, project_id: input.projectID ?? "",
      source_event_id: input.sourceEventID ?? "", source_event_type: `contact.${input.sourceKind}`,
      summary: input.summary,
      payload_json: { ...(input.payload ?? {}), app_message_id: messageID, contact_kind: input.sourceKind, urgent: input.urgent === true }
    });
    return { intent, messageID, duplicate: false };
  }).immediate();
  if (!delivered.duplicate) announceAppMessage(db, delivered.messageID);
  return delivered;
}

/** 推送候选用：这条 app_messages 是否是联系我写入的。 */
export function isAppContactMessage(db: RunnerDatabase, messageID: string): boolean {
  if (!messageID.startsWith(APP_CONTACT_MESSAGE_PREFIX)) return false;
  // 保留聊天记录，手机和桌面即使首次对账也不再补推旧追问。
  const matterId = appContactMatterId(messageID);
  if (matterId && getMatter(db, matterId) && ownerStopped(db, matterId)) return false;
  return Boolean(db.sqlite.query(
    "select 1 from pi_notification_intents where kind=? and json_extract(payload_json,'$.app_message_id')=? limit 1"
  ).get(APP_CONTACT_KIND, messageID));
}

/** 联系消息可指定待处理卡；推送回执仍按原消息计数，点击才定位到草稿。 */
export function appContactCardTarget(db: RunnerDatabase, messageID: string): string {
  const row = db.sqlite.query<{ card_id: string | null }, [string, string]>(
    "select json_extract(payload_json,'$.card_id') as card_id from pi_notification_intents where kind=? and json_extract(payload_json,'$.app_message_id')=? limit 1"
  ).get(APP_CONTACT_KIND, messageID);
  return typeof row?.card_id === "string" && row.card_id.startsWith("proposal:inbox-completion-reply:issue:")
    ? row.card_id : messageID;
}

/** 推送作息用：紧急的联系我消息下班也推。 */
export function isUrgentAppContactMessage(db: RunnerDatabase, messageID: string): boolean {
  return Boolean(db.sqlite.query(
    "select 1 from pi_notification_intents where kind=? and json_extract(payload_json,'$.app_message_id')=? and severity='urgent' limit 1"
  ).get(APP_CONTACT_KIND, messageID));
}
