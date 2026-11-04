import type { RunnerDatabase } from "../db/database.ts";
import { createExternalLink, listExternalLinksByExternal } from "../db/repositories/externalLinks.ts";
import {
  approveImReplyDraft,
  createImReplyDraft
} from "../db/repositories/imReplyOutbox.ts";
import { redactSensitiveText } from "../util/redact.ts";
import { cleanString, positiveInteger } from "../util/values.ts";

export type NotificationOutboxTarget = {
  chatID?: string;
  eventID?: number;
  messageID?: string;
  threadID?: string;
};

type QueueNotificationOutboxInput = {
  approvalActionID?: string;
  channel: string;
  content: string;
  createdBy?: string;
  issueID?: number;
  notificationID: string;
  notificationType: string;
  projectID?: string;
  target: NotificationOutboxTarget;
};

type QueueNotificationOutboxResult = {
  outboxID: number;
  queued: boolean;
  reason: "duplicate" | "queued";
};

// The production delivery authority for `operation_kind='im_reply'` rows is
// the registry-driven `dispatchImOutbox` in pi/notifications/imReplyOutboxDispatcher.ts.
// There is intentionally no second channel-sender dispatcher here: outbox
// rows claim/send/receipt exactly once through the generic dispatcher.

/**
 * sync_outbox remains the only external-delivery authority. The source column is
 * the channel route. Unified notification producers use the same im_reply
 * draft/outbox rows, while historical Feishu links remain valid dedupe facts.
 */
export function queueNotificationOutbox(
  db: RunnerDatabase,
  input: QueueNotificationOutboxInput
): QueueNotificationOutboxResult {
  const record = normalizeQueueInput(input);
  return db.transaction(() => {
    if (alreadyQueuedNotification(db, record.channel, record.notificationType, record.notificationID, record.target)) {
      return { outboxID: 0, queued: false, reason: "duplicate" as const };
    }
    const draft = createImReplyDraft(db, {
      approval_action_id: record.approvalActionID,
      content: record.content,
      created_by: record.createdBy,
      external_event_id: record.target.eventID,
      issue_id: record.issueID,
      risk: "low",
      source: record.channel,
      status: "pending",
      target_chat_id: record.target.chatID,
      target_message_id: record.target.messageID,
      target_thread_id: record.target.threadID
    });
    const approved = approveImReplyDraft(db, draft.id);
    createExternalLink(db, {
      conversation_id: record.target.threadID || record.target.chatID || record.target.messageID,
      external_event_id: record.target.eventID,
      external_id: record.notificationID,
      external_type: record.notificationType,
      issue_id: record.issueID,
      project_id: record.projectID,
      relationship: "notification",
      source: record.channel
    });
    return { outboxID: approved.outbox.id, queued: true, reason: "queued" as const };
  }).immediate();
}

export function alreadyQueuedNotification(
  db: RunnerDatabase,
  channel: string,
  notificationType: string,
  notificationID: string,
  target?: NotificationOutboxTarget
): boolean {
  const links = listExternalLinksByExternal(db, {
    externalID: cleanString(notificationID),
    externalType: cleanString(notificationType),
    limit: target ? 500 : 1,
    source: cleanString(channel)
  });
  if (!target) return links.length > 0;
  const ids = [target.chatID, target.threadID, target.messageID].filter(Boolean);
  // 老记录没有目标时不能安全判定，保守保持旧幂等行为，避免升级重放。
  return links.some(link => link.conversation_id === "" || ids.includes(link.conversation_id));
}

function normalizeQueueInput(input: QueueNotificationOutboxInput) {
  const target = {
    chatID: cleanString(input.target.chatID),
    eventID: positiveInteger(input.target.eventID),
    messageID: cleanString(input.target.messageID),
    threadID: cleanString(input.target.threadID)
  };
  if (target.chatID === "" && target.messageID === "" && target.threadID === "") {
    throw new Error("notification target is required");
  }
  return {
    approvalActionID: cleanString(input.approvalActionID),
    channel: requiredText(input.channel, "channel"),
    content: requiredText(redactSensitiveText(input.content), "content"),
    createdBy: cleanString(input.createdBy) || "notification_pipeline",
    issueID: positiveInteger(input.issueID),
    notificationID: requiredText(input.notificationID, "notificationID"),
    notificationType: requiredText(input.notificationType, "notificationType"),
    projectID: cleanString(input.projectID),
    target
  };
}

function requiredText(value: unknown, label: string): string {
  const text = cleanString(value);
  if (text === "") throw new Error(`${label} is required`);
  return text;
}
