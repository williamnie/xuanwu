import type { RunnerDatabase } from "../../db/database.ts";
import {
  createPiNotificationIntent,
  listPendingPiActionNotifications,
  listLatestPiNotificationIntentStatesForSources,
  type PendingPiActionNotification
} from "../../db/repositories/pi.ts";
import {
  resolveImNotificationConnectorID,
  resolveImNotificationTarget
} from "../../integrations/im/imNotificationTargets.ts";
import { routeNotification } from "../../notifications/unifiedNotificationPipeline.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { SUPERVISOR_NOTIFICATION_PREFIX } from "../../xuanwu/userFacingTerminology.ts";
import { cleanString } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";

export function queuePendingImActionNotifications(
  db: RunnerDatabase,
  options: { lookbackMs?: number; maxPerSweep?: number; now?: Date } = {}
): { failed: number; queued: number; scanned: number; skipped: number } {
  const summary = { failed: 0, queued: 0, scanned: 0, skipped: 0 };
  const cutoff = (options.now ?? new Date()).getTime() - (options.lookbackMs ?? 10 * 60_000);
  const cutoffText = new Date(cutoff).toISOString();
  const limit = Math.max(1, Math.min(20, Math.trunc(options.maxPerSweep ?? 5)));
  const actions = listPendingPiActionNotifications(db, cutoffText);
  const intents = new Map(listLatestPiNotificationIntentStatesForSources(
    db, "pi_action_pending", actions.map((action) => action.id)
  ).map((intent) => [intent.source_event_id, intent]));
  for (const action of actions) {
    summary.scanned += 1;
    const existing = intents.get(action.id);
    if ((existing && existing.state !== "failed") || summary.queued >= limit) {
      summary.skipped += 1;
      continue;
    }
    const connectorID = resolveImNotificationConnectorID(db, {
      conversationID: action.conversation_id,
      issueID: action.issue_id,
      projectID: action.project_id
    });
    const target = connectorID === "" ? null : resolveImNotificationTarget(db, {
      connectorID,
      conversationID: action.conversation_id,
      issueID: action.issue_id,
      projectID: action.project_id
    });
    if (!target) {
      recordUnroutable(db, action, connectorID);
      summary.failed += 1;
      continue;
    }
    const result = routeNotification(db, {
      approvalActionID: `pi_action:${action.id}`,
      content: pendingActionText(action),
      conversationID: target.thread_id || target.conversation_id,
      idempotencyKey: `pi_action_pending:${action.id}`,
      issueID: action.issue_id,
      kind: "pi_action_pending",
      notificationID: action.id,
      notificationType: "pi_action_pending_notification",
      payload: { action_id: action.id, action_type: action.action_type, issue_id: action.issue_id },
      projectID: action.project_id,
      requiresUser: true,
      routes: [{
        channel: target.connector_id,
        chatID: target.conversation_id,
        eventID: target.external_event_id,
        messageID: target.reply_to_message_id,
        threadID: target.thread_id
      }],
      severity: "actionable",
      sourceEventID: action.id,
      sourceEventType: "pi.action_pending",
      summary: `PI action ${action.id} pending approval`
    })[0];
    if (result?.queued) summary.queued += 1;
    else summary.skipped += 1;
  }
  return summary;
}

function recordUnroutable(
  db: RunnerDatabase,
  action: PendingPiActionNotification,
  connectorID: string
): void {
  createPiNotificationIntent(db, {
    conversation_id: action.conversation_id,
    decision: "send_now",
    error: connectorID === "" ? "missing_im_connector" : "missing_im_target",
    idempotency_key: `pi_action_pending:${action.id}:${connectorID || "unrouted"}`,
    issue_id: action.issue_id,
    kind: "pi_action_pending",
    payload_json: { action_id: action.id, action_type: action.action_type, issue_id: action.issue_id },
    project_id: action.project_id,
    requires_user: 1,
    severity: "actionable",
    source_event_id: action.id,
    source_event_type: "pi.action_pending",
    state: "failed",
    summary: `PI action ${action.id} pending approval; IM target missing`,
    target_channel: connectorID
  });
}

function pendingActionText(action: PendingPiActionNotification): string {
  const payload = object(action.payload_json);
  const detail = redactSensitiveText(JSON.stringify({
    capability: cleanString(payload.capability_id),
    permission: cleanString(payload.permission),
    provider: cleanString(payload.provider_id),
    tool: cleanString(payload.tool_name)
  })).slice(0, 360);
  return [
    bt("b.pi.actions.pendingActionNotifications.2", { SUPERVISOR_NOTIFICATION_PREFIX: SUPERVISOR_NOTIFICATION_PREFIX(), value: action.issue_id > 0 ? `#${action.issue_id}` : bt("b.pi.actions.pendingActionNotifications.1") }),
    bt("b.pi.actions.pendingActionNotifications.3", { action_type: action.action_type, id: action.id }),
    detail === "{}" ? "" : bt("b.pi.actions.pendingActionNotifications.4", { detail }),
    bt("b.pi.actions.pendingActionNotifications.5")
  ].filter(Boolean).join("\n");
}

function object(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== "string") return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}
