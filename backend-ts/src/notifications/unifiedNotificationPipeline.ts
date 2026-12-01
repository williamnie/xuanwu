import { type NotificationOutboxTarget, alreadyQueuedNotification } from "./notificationOutbox.ts";
import { type PiNotificationIntent, readProjectPiPolicy, updatePiNotificationIntent, createPiNotificationIntent } from "../db/repositories/pi.ts";
import { parseRecord } from "../util/json.ts";
import { cleanString, positiveInteger, requiredText } from "../util/values.ts";
import { applyNotificationSpeaker, notificationPresentation } from "./notificationPresentation.ts";
import { readUserSchedule, userQuietResumeAt } from "../pi/contact/userSchedule.ts";
import { redactSensitiveText } from "../util/redact.ts";
import { quietHoursResumeAt } from "../schedule/cronSchedule.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { appPrimaryDecision } from "./appPrimaryRouting.ts";
import { deliverVerbatimIntent, isVerbatimIntent } from "../pi/contact/contactDelivery.ts";
import { ownerNotificationHold, bypassOwnerPolicy } from "./ownerNotificationPolicy.ts";
import { claimedNotification, notificationSubjects, notificationTargetKey } from "./notificationSubjects.ts";
import { resolvePiNotificationPreference } from "../pi/notifications/notificationPreferenceResolver.ts";
import { createExternalLink } from "../db/repositories/externalLinks.ts";
import { createHash } from "node:crypto";
import { appIsOnline } from "../app/appPresence.ts";
import { bt } from "../i18n/text.ts";

export type NotificationRoute = NotificationOutboxTarget & { channel: string };

export type NotificationDecision = "aggregate" | "send_now" | "suppress";

export type UnifiedNotificationInput = {
  approvalActionID?: string;
  content: string;
  conversationID?: string;
  decision?: NotificationDecision;
  deepLink?: string;
  idempotencyKey: string;
  issueID?: number;
  kind: string;
  notificationID?: string;
  notificationType: string;
  now?: Date;
  payload?: Record<string, unknown>;
  projectID?: string;
  requiresUser?: boolean;
  routes: NotificationRoute[];
  runGroupID?: string;
  severity?: string;
  sourceEventID?: string;
  sourceEventSequenceID?: number;
  sourceEventType?: string;
  summary: string;
};

export type UnifiedNotificationRouteResult = {
  decision: NotificationDecision;
  intent: PiNotificationIntent;
  outboxID: number;
  queued: boolean;
  reason: "agent_pending" | "aggregated" | "channel_filtered" | "duplicate" | "queued" | "suppressed";
  route: NotificationRoute;
};

export function normalizeInput(db: RunnerDatabase, input: UnifiedNotificationInput) {
  const presentation = notificationPresentation(db);
  return {
    approvalActionID: cleanString(input.approvalActionID),
    content: input.payload?.delivery_mode === "verbatim" ? requiredText(redactSensitiveText(input.content), "content") : applyNotificationSpeaker(
      requiredText(redactSensitiveText(input.content), "content"),
      presentation
    ),
    conversationID: cleanString(input.conversationID),
    decision: input.decision,
    deepLink: safeDeepLink(input.deepLink),
    idempotencyKey: requiredText(input.idempotencyKey, "idempotencyKey"),
    issueID: positiveInteger(input.issueID),
    kind: requiredText(input.kind, "kind"),
    notificationID: cleanString(input.notificationID),
    notificationType: requiredText(input.notificationType, "notificationType"),
    now: input.now ?? new Date(),
    payload: input.payload ?? {},
    projectID: cleanString(input.projectID),
    requiresUser: input.requiresUser === true,
    runGroupID: cleanString(input.runGroupID),
    severity: cleanString(input.severity) || "info",
    sourceEventID: cleanString(input.sourceEventID),
    sourceEventSequenceID: positiveInteger(input.sourceEventSequenceID),
    sourceEventType: cleanString(input.sourceEventType),
    summary: requiredText(redactSensitiveText(input.summary), "summary")
  };
}

export function notificationDecision(
  input: ReturnType<typeof normalizeInput>,
  preferenceMode: string,
  quietUntil: string
): NotificationDecision {
  if (input.requiresUser || urgentSeverity(input.severity)) return "send_now";
  if (quietUntil !== "") return "aggregate";
  if (input.decision) return input.decision;
  if (preferenceMode === "quiet" || preferenceMode === "digest") return "aggregate";
  return "send_now";
}

/**
 * 安静时段的恢复时间。来源：项目的 `quiet_hours_json`；TD-6 4.2：路由到联系我渠道时再加上用户作息
 * （下班即安静），两者取并集，返回更晚的恢复时间。都不安静时返回 ""。
 */
export function quietResumeAt(
  db: RunnerDatabase, projectID: string, now: Date, options: { contactRoute?: boolean } = {}
): string {
  const project = projectID === "" ? "" : projectQuietResumeAt(db, projectID, now);
  const user = options.contactRoute ? userQuietResumeAt(readUserSchedule(db), now) : "";
  return laterTime(project, user);
}

function projectQuietResumeAt(db: RunnerDatabase, projectID: string, now: Date): string {
  const policy = readProjectPiPolicy(db, projectID);
  return quietHoursResumeAt({
    mode: "daily",
    next_run_at: now.toISOString(),
    quiet_hours_json: policy.quiet_hours_json,
    time_of_day: "00:00",
    timezone: policy.timezone
  }, now);
}

export function laterTime(left: string, right: string): string {
  if (left === "") return right;
  if (right === "") return left;
  return Date.parse(left) >= Date.parse(right) ? left : right;
}

export function preferenceChannels(policy: Record<string, unknown>): string[] {
  const value = policy.channels;
  return Array.isArray(value) ? value.map(cleanString).filter(Boolean) : [];
}

export function urgentSeverity(value: string): boolean {
  return ["actionable", "budget_exhausted", "needs_user", "pi_unavailable", "unsafe_or_external", "urgent"]
    .includes(value.toLowerCase());
}

export function withDeepLink(db: RunnerDatabase, intent: PiNotificationIntent, value: string | undefined): PiNotificationIntent {
  const deepLink = safeDeepLink(value);
  if (deepLink === "") return intent;
  const payload = parseRecord(intent.payload_json);
  if (payload.deep_link === deepLink) return intent;
  return updatePiNotificationIntent(db, intent.id, { payload_json: { ...payload, deep_link: deepLink } });
}

export function payloadWithDeepLink(payload: Record<string, unknown>, value: string): Record<string, unknown> {
  return value === "" ? payload : { ...payload, deep_link: value };
}

export function contentWithDeepLink(content: string, value: string | undefined): string {
  const link = safeDeepLink(value);
  return link === "" || content.includes(link) ? content : bt("b.notifications.unifiedNotificationPipeline.1", { content, link });
}

export function safeDeepLink(value: unknown): string {
  const text = cleanString(value);
  if (text.startsWith("#/") || text.startsWith("/api/")) return text;
  return "";
}

export function uniqueRoutes(routes: NotificationRoute[]): NotificationRoute[] {
  const seen = new Set<string>();
  return routes.map(normalizeRoute).filter((route) => {
    const key = [route.channel, route.chatID, route.threadID, route.messageID].join("\0");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function normalizeRoute(route: NotificationRoute): NotificationRoute {
  const normalized = {
    channel: requiredText(route.channel, "route.channel"),
    chatID: cleanString(route.chatID),
    eventID: positiveInteger(route.eventID),
    messageID: cleanString(route.messageID),
    threadID: cleanString(route.threadID)
  };
  if (normalized.chatID === "" && normalized.threadID === "" && normalized.messageID === "") {
    throw new Error(`notification route ${normalized.channel} requires a target`);
  }
  return normalized;
}

export function routeFromIntent(intent: PiNotificationIntent): NotificationRoute {
  return normalizeRoute({
    channel: intent.target_channel,
    chatID: intent.target_chat_id,
    messageID: intent.target_message_id,
    threadID: intent.target_thread_id
  });
}

export function duplicateResult(intent: PiNotificationIntent, route: NotificationRoute): UnifiedNotificationRouteResult {
  return {
    decision: decisionValue(intent.decision),
    intent,
    outboxID: intent.sent_outbox_id,
    queued: false,
    reason: "duplicate",
    route
  };
}

export function noQueueResult(
  intent: PiNotificationIntent,
  route: NotificationRoute,
  reason: "aggregated" | "channel_filtered" | "suppressed"
): UnifiedNotificationRouteResult {
  return {
    decision: decisionValue(intent.decision),
    intent,
    outboxID: 0,
    queued: false,
    reason,
    route
  };
}

export function decisionValue(value: string): NotificationDecision {
  return value === "send_now" || value === "suppress" ? value : "aggregate";
}

export function stateForDecision(decision: NotificationDecision): string {
  if (decision === "send_now") return "ready";
  if (decision === "suppress") return "suppressed";
  return "aggregated";
}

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
