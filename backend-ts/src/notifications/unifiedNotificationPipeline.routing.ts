import { appIsOnline } from "../app/appPresence.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { createHash } from "node:crypto";
import { createExternalLink } from "../db/repositories/externalLinks.ts";
import { createPiNotificationIntent, updatePiNotificationIntent, type PiNotificationIntent } from "../db/repositories/pi.ts";
import { resolvePiNotificationPreference } from "../pi/notifications/notificationPreferenceResolver.ts";
import { alreadyQueuedNotification } from "./notificationOutbox.ts";
import { applyNotificationSpeaker, notificationPresentation } from "./notificationPresentation.ts";
import { cleanString } from "../util/values.ts";
import type { UnifiedNotificationInput, UnifiedNotificationRouteResult, NotificationRoute } from "./unifiedNotificationPipeline.model.ts";
import { uniqueRoutes, routeFromIntent, withDeepLink, duplicateResult, noQueueResult, contentWithDeepLink, decisionValue, preferenceChannels, quietResumeAt, notificationDecision, payloadWithDeepLink, stateForDecision } from "./unifiedNotificationPipeline.presentation.ts";
import { normalizeInput } from "./unifiedNotificationPipeline.presentation.ts";
import { claimedNotification, notificationSubjects, notificationTargetKey } from "./notificationSubjects.ts";
import { ownerNotificationHold, bypassOwnerPolicy } from "./ownerNotificationPolicy.ts";
import { deliverVerbatimIntent, isVerbatimIntent } from "../pi/contact/contactDelivery.ts";
import { appPrimaryDecision } from "./appPrimaryRouting.ts";
import { parseRecord } from "../util/json.ts";

/**
 * pi_notification_intents is the intent authority. Each channel gets a stable
 * child idempotency key, then all external writes flow through sync_outbox.
 */
export function routeNotification(
  db: RunnerDatabase,
  input: UnifiedNotificationInput
): UnifiedNotificationRouteResult[] {
  const routes = uniqueRoutes(input.routes);
  const normalized = normalizeInput(db, input);
  return routes.map((route) => routeOne(db, normalized, route));
}

export function queueExistingNotificationIntent(
  db: RunnerDatabase,
  input: {
    approvalActionID?: string;
    content: string;
    deepLink?: string;
    intent: PiNotificationIntent;
    notificationID?: string;
    notificationType: string;
    route?: NotificationRoute;
    now?: Date;
  }
): UnifiedNotificationRouteResult {
  const route = input.route ?? routeFromIntent(input.intent);
  const updated = withDeepLink(db, input.intent, input.deepLink);
  if (updated.sent_outbox_id > 0) return duplicateResult(updated, route);
  if (updated.state === "agent_pending") return duplicateResult(updated, route);
  if (updated.state === "suppressed") {
    return noQueueResult(updated, route, "suppressed");
  }
  if (updated.state === "aggregated") {
    return noQueueResult(updated, route, "aggregated");
  }
  if (alreadyQueuedNotification(
    db,
    route.channel,
    input.notificationType,
    cleanString(input.notificationID) || updated.idempotency_key,
    route
  )) {
    const duplicate = updatePiNotificationIntent(db, updated.id, {
      decision: "suppress",
      error: "duplicate_notification_link",
      state: "suppressed"
    });
    return duplicateResult(duplicate, route);
  }
  if (isVerbatimIntent(updated)) {
    const delivered = deliverVerbatimIntent(db, updated, input.now);
    if (delivered.outboxID > 0) createExternalLink(db, {
      conversation_id: route.threadID || route.chatID || route.messageID,
      external_id: cleanString(input.notificationID) || updated.idempotency_key,
      external_type: input.notificationType, relationship: "notification", source: route.channel,
      issue_id: updated.issue_id, project_id: updated.project_id
    });
    return { decision: decisionValue(delivered.intent?.decision || updated.decision), intent: delivered.intent ?? updated,
      outboxID: delivered.outboxID, queued: delivered.outboxID > 0,
      reason: delivered.outboxID > 0 ? "queued" : delivered.status === "held" || delivered.status === "capped" ? "aggregated" : "duplicate", route };
  }
  const pending = stageAgentCommunication(db, updated, {
    approvalActionID: input.approvalActionID,
    content: applyNotificationSpeaker(
      contentWithDeepLink(input.content, input.deepLink),
      notificationPresentation(db)
    ),
    notificationID: cleanString(input.notificationID) || updated.idempotency_key,
    notificationType: input.notificationType,
    route
  });
  return {
    decision: decisionValue(pending.decision),
    intent: pending,
    outboxID: 0,
    queued: true,
    reason: "agent_pending",
    route
  };
}

export function routeOne(
  db: RunnerDatabase,
  input: ReturnType<typeof normalizeInput>,
  route: NotificationRoute
): UnifiedNotificationRouteResult {
  return db.transaction(() => routeOneLocked(db, input, route)).immediate();
}

function routeOneLocked(db: RunnerDatabase, input: ReturnType<typeof normalizeInput>, route: NotificationRoute): UnifiedNotificationRouteResult {
  const legacyKey = `${input.idempotencyKey}:${route.channel}`;
  const legacy = db.sqlite.query<{ target_chat_id: string; target_thread_id: string; target_message_id: string }, [string]>(
    "select target_chat_id,target_thread_id,target_message_id from pi_notification_intents where idempotency_key=?"
  ).get(legacyKey);
  const sameLegacyTarget = legacy && notificationTargetKey({ channel: route.channel, chatID: legacy.target_chat_id, threadID: legacy.target_thread_id, messageID: legacy.target_message_id }) === notificationTargetKey(route);
  const key = sameLegacyTarget ? legacyKey : `${legacyKey}:${createHash("sha256").update(notificationTargetKey(route)).digest("hex").slice(0, 20)}`;
  const subjects = notificationSubjects(input.kind, input.payload);
  if (subjects.length > 0) {
    const claimed = claimedNotification(db, route, subjects);
    if (claimed) return duplicateResult(claimed, route);
  }
  const preference = resolvePiNotificationPreference(db, {
    conversationID: input.conversationID,
    eventSequence: input.sourceEventSequenceID,
    projectID: input.projectID,
    referenceTime: input.now.toISOString(),
    runGroupID: input.runGroupID
  });
  const allowedChannels = preferenceChannels(preference.effective.digest_policy);
  const channelFiltered = allowedChannels.length > 0 && !allowedChannels.includes(route.channel);
  // 本人作息由 ownerNotificationHold 按消息类型及开关统一决定，项目静默仍独立保留。
  const quietUntil = quietResumeAt(db, input.projectID, input.now);
  const ownerHold = ownerNotificationHold(db, { ...route, kind: input.kind, severity: input.severity, now: input.now });
  const appPrimary = appPrimaryDecision(db, route.channel, { ...input, idempotencyKey: key, subjects });
  const appCovered = Boolean(appPrimary) || subjects.length > 0 && appIsOnline(db, input.now.getTime());
  const decision = appCovered || channelFiltered
    ? "suppress"
    : ownerHold ? "aggregate" : bypassOwnerPolicy(input.kind, input.severity) ? "send_now" : notificationDecision(input, preference.effective.mode, quietUntil);
  const intent = createPiNotificationIntent(db, {
    conversation_id: input.conversationID,
    decision,
    error: appPrimary ? appPrimary.error : appCovered ? "app_online" : channelFiltered ? "channel_filtered_by_preference" : ownerHold?.reason || "",
    flush_after_at: decision === "aggregate" ? ownerHold ? ownerHold.until : quietUntil : "",
    idempotency_key: key,
    issue_id: input.issueID,
    kind: input.kind,
    payload_json: payloadWithDeepLink({ ...input.payload, ...(subjects.length ? { notification_subjects: subjects } : {}),
      ...(ownerHold ? { owner_held_at: input.now.toISOString(),
        ...(input.payload.delivery_mode === "verbatim" ? {} : { agent_communication: {
          content_seed: input.content, notification_id: input.notificationID || key, notification_type: input.notificationType,
          approval_action_id: input.approvalActionID, route
        } }) } : {}) }, input.deepLink),
    preference_id: preference.preferenceID,
    project_id: input.projectID,
    ready_at: decision === "send_now" ? input.now.toISOString() : "",
    requires_user: input.requiresUser ? 1 : 0,
    run_group_id: input.runGroupID,
    severity: input.severity,
    source_event_id: input.sourceEventID,
    source_event_sequence_id: input.sourceEventSequenceID,
    source_event_type: input.sourceEventType,
    state: stateForDecision(decision),
    summary: input.summary,
    target_channel: route.channel,
    target_chat_id: route.chatID,
    target_message_id: route.messageID,
    target_thread_id: route.threadID
  });
  if (intent.sent_outbox_id > 0) return duplicateResult(intent, route);
  if (intent.state === "suppressed" || intent.decision === "suppress") {
    const reason = intent.error === "channel_filtered_by_preference" ? "channel_filtered" : "suppressed";
    return noQueueResult(intent, route, reason);
  }
  if (intent.state === "aggregated" || intent.decision === "aggregate") {
    return noQueueResult(intent, route, "aggregated");
  }
  return queueExistingNotificationIntent(db, {
    approvalActionID: input.approvalActionID,
    content: input.content,
    deepLink: input.deepLink,
    intent,
    notificationID: input.notificationID,
    notificationType: input.notificationType,
    route,
    now: input.now
  });
}

export function stageAgentCommunication(
  db: RunnerDatabase,
  intent: PiNotificationIntent,
  input: {
    approvalActionID?: string;
    content: string;
    notificationID: string;
    notificationType: string;
    route: NotificationRoute;
  }
): PiNotificationIntent {
  const payload = parseRecord(intent.payload_json);
  return updatePiNotificationIntent(db, intent.id, {
    error: "",
    payload_json: {
      ...payload,
      agent_communication: {
        approval_action_id: cleanString(input.approvalActionID),
        content_seed: input.content,
        notification_id: input.notificationID,
        notification_type: input.notificationType,
        route: input.route
      }
    },
    state: "agent_pending"
  });
}
