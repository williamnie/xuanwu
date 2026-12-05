import { type PiNotificationIntent, getPiNotificationIntent, markPiApprovalDelivered, updatePiNotificationIntent, createPiActionEvent, getPiAction, getPiApprovalRequest, listPiNotificationIntents } from "../db/repositories/pi.ts";
import { parseObject as safePayload } from "../util/json.ts";
import { bypassOwnerPolicy, ownerNotificationHold } from "./ownerNotificationPolicy.ts";
import { cleanString, objectValue, positiveInteger } from "../util/values.ts";
import { redactSensitiveText } from "../util/redact.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { createHash } from "node:crypto";
import { applyNotificationSpeaker, containsQuestionLikeLanguage, notificationPresentation, type NotificationPresentation } from "./notificationPresentation.ts";
import { agentCommunicationIncident, resolveAgentCommunicationIncident } from "./agentCommunicationIncidents.ts";
import { queueNotificationOutbox } from "./notificationOutbox.ts";
import { notificationPayload } from "./notificationSubjects.ts";
import { deliverVerbatimIntent, isVerbatimIntent } from "../pi/contact/contactDelivery.ts";
import { createExternalLink } from "../db/repositories/externalLinks.ts";
import { bt } from "../i18n/text.ts";

export type AgentCommunicationDecision = {
  decision: "send" | "suppress";
  message: string;
  rationale: string;
};

export type AgentCommunicationDecisionInput = {
  intents: PiNotificationIntent[];
  now: Date;
};

export type AgentCommunicationDecider = (
  input: AgentCommunicationDecisionInput
) => Promise<AgentCommunicationDecision>;

export type AgentCommunicationGatewayResult = {
  fallback: number;
  failed: number;
  groups: number;
  intents: number;
  queued: number;
  suppressed: number;
};

export type CommunicationEnvelope = {
  approvalActionID: string;
  channel: string;
  contentSeed: string;
  notificationID: string;
  notificationType: string;
  target: { chatID: string; eventID: number; messageID: string; threadID: string };
};

export type AgentCommunicationFailure = {
  code: "agent_output_invalid" | "agent_unavailable";
  message: string;
};

export const DEFAULT_LIMIT = 50;

export function communicationGroups(intents: PiNotificationIntent[]): PiNotificationIntent[][] {
  const groups = new Map<string, PiNotificationIntent[]>();
  for (const intent of intents) {
    const envelope = communicationEnvelope(intent);
    const actionBoundary = envelope.approvalActionID === "" ? "batch" : envelope.approvalActionID;
    const policyClass = bypassOwnerPolicy(intent.kind, intent.severity) ? "exempt"
      : ["pi_action_pending", "pi_needs_user", "pending_digest"].includes(intent.kind) ? "pending" : "ordinary";
    const key = [intent.project_id, envelope.channel, deliveryTargetIdentity(envelope), actionBoundary, policyClass].join("\0");
    const group = groups.get(key) ?? [];
    group.push(intent);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function communicationEnvelope(intent: PiNotificationIntent): CommunicationEnvelope {
  const value = objectValue(safePayload(intent.payload_json).agent_communication);
  const route = objectValue(value.route);
  return {
    approvalActionID: cleanString(value.approval_action_id),
    channel: cleanString(route.channel) || intent.target_channel,
    contentSeed: cleanString(value.content_seed),
    notificationID: cleanString(value.notification_id),
    notificationType: cleanString(value.notification_type),
    target: {
      chatID: cleanString(route.chatID) || cleanString(route.chat_id) || intent.target_chat_id,
      eventID: positiveInteger(route.eventID) || positiveInteger(route.event_id),
      messageID: cleanString(route.messageID) || cleanString(route.message_id) || intent.target_message_id,
      threadID: cleanString(route.threadID) || cleanString(route.thread_id) || intent.target_thread_id
    }
  };
}

export function markSent(db: RunnerDatabase, intent: PiNotificationIntent, outboxID: number, now: Date): void {
  updatePiNotificationIntent(db, intent.id, {
    error: "",
    sent_at: now.toISOString(),
    sent_outbox_id: outboxID,
    state: "sent"
  });
}

export function markSuppressed(db: RunnerDatabase, intent: PiNotificationIntent, reason: string): void {
  updatePiNotificationIntent(db, intent.id, {
    decision: "suppress",
    error: redactSensitiveText(reason),
    state: "suppressed"
  });
}

export function markApprovalDelivered(db: RunnerDatabase, intents: PiNotificationIntent[]): void {
  for (const intent of intents) {
    const envelope = communicationEnvelope(intent);
    if (envelope.notificationType !== "feishu_approval_notification" || envelope.approvalActionID === "") continue;
    markPiApprovalDelivered(db, envelope.approvalActionID, { channel: envelope.channel });
  }
}

export function markCoveredIntents(
  db: RunnerDatabase,
  parents: PiNotificationIntent[],
  outboxID: number,
  now: Date,
  reason: string
): void {
  for (const id of coveredIntentIDs(parents)) {
    const intent = getPiNotificationIntent(db, id);
    if (!intent || intent.sent_outbox_id > 0 || intent.state === "sent") continue;
    if (outboxID > 0) markSent(db, intent, outboxID, now);
    else markSuppressed(db, intent, reason);
  }
}

export function coveredIntentIDs(intents: PiNotificationIntent[]): string[] {
  const ids = intents.flatMap((intent) => {
    const value = safePayload(intent.payload_json).intent_ids;
    return Array.isArray(value) ? value.map(cleanString).filter(Boolean) : [];
  });
  return [...new Set(ids)];
}

export function hasTarget(envelope: CommunicationEnvelope): boolean {
  return [envelope.target.chatID, envelope.target.threadID, envelope.target.messageID]
    .some((value) => cleanString(value) !== "");
}

export function singleIssueID(intents: PiNotificationIntent[]): number {
  const ids = [...new Set(intents.map((intent) => intent.issue_id).filter((id) => id > 0))];
  return ids.length === 1 ? ids[0]! : 0;
}

export function groupDigest(intents: PiNotificationIntent[]): string {
  const ids = intents.map((intent) => intent.id).sort().join("\0");
  return createHash("sha256").update(ids).digest("hex").slice(0, 20);
}

export function fallbackIdentity(intent: PiNotificationIntent): string {
  const envelope = communicationEnvelope(intent);
  return createHash("sha256").update([
    intent.project_id,
    envelope.channel,
    deliveryTargetIdentity(envelope)
  ].join("\0")).digest("hex").slice(0, 16);
}

export function deliveryTargetIdentity(envelope: CommunicationEnvelope): string {
  return envelope.target.chatID || envelope.target.threadID || envelope.target.messageID;
}

export function boundedLimit(value: number | undefined): number {
  return Number.isInteger(value) && (value ?? 0) > 0 ? Math.min(value!, DEFAULT_LIMIT) : DEFAULT_LIMIT;
}

export function emptyResult(intents: number, groups: number): AgentCommunicationGatewayResult {
  return { fallback: 0, failed: 0, groups, intents, queued: 0, suppressed: 0 };
}

export function safeError(error: unknown): string {
  const message = redactSensitiveText(error instanceof Error ? error.message : String(error));
  return message.split("\n", 1)[0]!.slice(0, 240);
}

export function isExplicitSubscriptionDelivery(intent: PiNotificationIntent): boolean {
  return intent.kind === "automation_watch_terminal" || intent.kind === "issue_completion_watch_satisfied";
}

export function explicitSubscriptionMessage(
  intents: PiNotificationIntent[],
  presentation: NotificationPresentation
): string {
  const messages = [...new Set(intents
    .filter(isExplicitSubscriptionDelivery)
    .map((intent) => communicationEnvelope(intent).contentSeed)
    .filter(Boolean))];
  const fallback = presentation.language === "zh-CN"
    ? bt("b.notifications.agentCommunicationGateway.1", { display_name: presentation.display_name })
    : `${presentation.display_name}: The watch you subscribed to has ended and the result is ready.`;
  return applyNotificationSpeaker(messages.join("\n\n") || fallback, presentation);
}

export function queueAgentMessage(db: RunnerDatabase, intents: PiNotificationIntent[], content: string) {
  const first = intents[0]!;
  const envelope = communicationEnvelope(first);
  return queueNotificationOutbox(db, {
    approvalActionID: envelope.approvalActionID,
    channel: envelope.channel,
    content,
    createdBy: "notification_agent",
    issueID: singleIssueID(intents),
    notificationID: `agent:${groupDigest(intents)}`,
    notificationType: "agent_communication",
    projectID: first.project_id,
    target: envelope.target
  });
}

export function queueAgentFailureFallback(
  db: RunnerDatabase,
  intents: PiNotificationIntent[],
  now: Date,
  failureCode: AgentCommunicationFailure["code"]
): boolean {
  const first = intents[0];
  if (!first) return false;
  const presentation = notificationPresentation(db);
  const envelope = communicationEnvelope(first);
  if (!hasTarget(envelope)) return false;
  const issue = singleIssueID(intents);
  const subject = issue > 0 ? `issue #${issue}` : bt("b.notifications.agentCommunicationGateway.2");
  const content = fallbackMessage(presentation, failureCode, subject);
  return db.transaction(() => {
    const incident = agentCommunicationIncident(db, {
      identity: fallbackIdentity(first), projectID: first.project_id, failureCode, now
    });
    if (incident.status !== "open") return false;
    return queueNotificationOutbox(db, {
      channel: envelope.channel,
      content,
      createdBy: "notification_agent_fallback",
      issueID: issue,
      notificationID: `agent-communication-fallback:${incident.id}`,
      notificationType: "agent_communication_fallback",
      projectID: first.project_id,
      target: envelope.target
    }).queued;
  }).immediate();
}

export function mayAskUser(intents: PiNotificationIntent[]): boolean {
  return intents.some((intent) => intent.requires_user === 1 ||
    intent.kind === "pi_action_pending" || /approval/i.test(intent.kind));
}

export function recordNonActionableQuestionObservation(
  db: RunnerDatabase,
  intents: PiNotificationIntent[],
  decision: AgentCommunicationDecision
): void {
  if (decision.decision !== "send" || mayAskUser(intents) || !containsQuestionLikeLanguage(decision.message)) return;
  const first = intents[0];
  if (!first) return;
  try {
    createPiActionEvent(db, {
      action_id: `notification-presentation:${groupDigest(intents)}`,
      actor: "notification_agent",
      conversation_id: first.conversation_id,
      decision: "observe",
      event_type: "notification.presentation.non_actionable_question",
      issue_id: singleIssueID(intents),
      payload_json: JSON.stringify({
        intent_ids: intents.map((intent) => intent.id),
        kinds: [...new Set(intents.map((intent) => intent.kind))]
      }),
      project_id: first.project_id,
      reason: "non-actionable notification used question-like language"
    });
  } catch (error) {
    console.warn("[notification-presentation] failed to record question observation:", safeError(error));
  }
}

export function fallbackMessage(
  presentation: NotificationPresentation,
  failureCode: AgentCommunicationFailure["code"],
  subject: string
): string {
  if (presentation.language === "en-US") {
    return failureCode === "agent_output_invalid"
      ? `${presentation.display_name} responded, but the automatic notification format was invalid, so I paused this batch to avoid noise. Normal chat is unaffected.`
      : `${presentation.display_name} is temporarily unavailable, so I paused automatic notifications for ${subject}. Check the Agent/provider runtime; notifications will resume after recovery.`;
  }
  return failureCode === "agent_output_invalid"
    ? bt("b.notifications.agentCommunicationGateway.3", { display_name: presentation.display_name })
    : bt("b.notifications.agentCommunicationGateway.4", { display_name: presentation.display_name, subject });
}

export function classifyAgentCommunicationFailure(error: unknown): AgentCommunicationFailure {
  const message = safeError(error);
  return {
    code: /invalid communication|suppressed an actionable communication|empty user message/i.test(message)
      ? "agent_output_invalid"
      : "agent_unavailable",
    message
  };
}

/**
 * v0.4.0 M2.6：通知网关不再调模型。线上 14 天该模型只做过两件事：例行进度（开工、完成、待批）一律不发，
 * 要主人拿主意的照发——而改写还丢过私信原文和链接。现在按同样的规则直接判定：要主人动手的原样发，其余不发
 * （App 与主 Pi 已在展示）；显式订阅的结果由 validateDecision 保证必发。
 */
export function decideAgentCommunication(input: AgentCommunicationDecisionInput): AgentCommunicationDecision {
  const actionable = input.intents.filter((intent) => intent.requires_user === 1);
  if (actionable.length === 0) return { decision: "suppress", message: "", rationale: "routine progress is shown in the app" };
  const message = [...new Set(actionable.map((intent) => communicationEnvelope(intent).contentSeed || cleanString(intent.summary)).filter(Boolean))].join("\n\n");
  return { decision: "send", message: redactSensitiveText(message).slice(0, 8_000), rationale: "needs the owner" };
}

export function validateDecision(
  decision: AgentCommunicationDecision,
  intents: PiNotificationIntent[],
  presentation: NotificationPresentation
): AgentCommunicationDecision {
  if (decision.decision === "suppress" && intents.some(isExplicitSubscriptionDelivery)) {
    return {
      decision: "send",
      message: explicitSubscriptionMessage(intents, presentation),
      rationale: "explicit subscription delivery cannot be suppressed"
    };
  }
  if (intents.some((intent) => intent.requires_user === 1) && decision.decision !== "send") {
    throw new Error("Agent suppressed an actionable communication");
  }
  if (decision.decision === "send" && cleanString(decision.message) === "") {
    throw new Error("Agent returned an empty user message");
  }
  return decision;
}

/**
 * All normal user-visible notification intents stop here before outbox write.
 * decideAgentCommunication decides deterministically; an injected decider is kept for tests.
 */
export async function runAgentCommunicationGatewayOnce(
  db: RunnerDatabase,
  options: { decide?: AgentCommunicationDecider; limit?: number; now?: Date } = {}
): Promise<AgentCommunicationGatewayResult> {
  const now = options.now ?? new Date();
  const all = listPiNotificationIntents(db, { state: "agent_pending" })
    .slice(0, boundedLimit(options.limit));
  // TD-6 3.5：verbatim（待决汇总、简报、Pi 找你）不经通知 Agent 决定与改写，直接原样投递。
  const verbatim = all.filter(isVerbatimIntent);
  const pending = all.filter((intent) => !isVerbatimIntent(intent));
  const groups = communicationGroups(pending);
  const result = emptyResult(all.length, groups.length + verbatim.length);
  for (const intent of verbatim) {
    const delivered = deliverVerbatimIntent(db, intent, now);
    if (delivered.outboxID > 0) result.queued += 1;
    else result.suppressed += 1;
  }
  for (const intents of groups) {
    await processGroup(db, intents, options.decide ?? (async (input) => decideAgentCommunication(input)), now, result);
  }
  return result;
}

export async function processGroup(
  db: RunnerDatabase,
  intents: PiNotificationIntent[],
  decide: AgentCommunicationDecider,
  now: Date,
  result: AgentCommunicationGatewayResult
): Promise<void> {
  const active = intents.filter((intent) => notificationStillRelevant(db, intent));
  const stale = intents.filter((intent) => !active.includes(intent));
  for (const intent of stale) markSuppressed(db, intent, "action_no_longer_pending");
  result.suppressed += stale.length;
  if (active.length === 0) return;
  try {
    const presentation = notificationPresentation(db);
    const decision = validateDecision(await decide({ intents: active, now }), active, presentation);
    resolveAgentCommunicationIncident(db, fallbackIdentity(active[0]!), now);
    recordNonActionableQuestionObservation(db, active, decision);
    if (decision.decision === "suppress") {
      db.transaction(() => {
        const current = active.filter(intent => getPiNotificationIntent(db, intent.id)?.state === "agent_pending");
        for (const intent of current) markSuppressed(db, intent, `agent_suppressed:${decision.rationale}`);
        markCoveredIntents(db, current, 0, now, `agent_suppressed:${decision.rationale}`);
        result.suppressed += current.length;
      }).immediate();
      return;
    }
    // 模型调用之外的事务：并行网关不能重复占用名额或投递同一批 intent。
    const queued = db.transaction(() => {
      if (active.some(intent => getPiNotificationIntent(db, intent.id)?.state !== "agent_pending")) return false;
      if (active.some(intent => !notificationStillRelevant(db, intent))) return false;
      const first = active[0]!;
      const exempt = active.some(intent => bypassOwnerPolicy(intent.kind, intent.severity));
      const hold = exempt ? null : ownerNotificationHold(db, {
        kind: first.kind, severity: first.severity, channel: first.target_channel, chatID: first.target_chat_id, now,
        heldAt: String(notificationPayload(first).owner_held_at || first.created_at)
      });
      if (hold) {
        for (const intent of active) updatePiNotificationIntent(db, intent.id, {
          state: "aggregated", decision: "aggregate", error: hold.reason, flush_after_at: hold.until,
          payload_json: { ...notificationPayload(intent), owner_held_at: notificationPayload(intent).owner_held_at || now.toISOString() }
        });
        return false;
      }
      const queued = queueAgentMessage(db, active, applyNotificationSpeaker(decision.message, presentation));
      if (!queued.queued) return false;
      recordOriginalNotificationLinks(db, active);
      for (const intent of active) markSent(db, intent, queued.outboxID, now);
      markCoveredIntents(db, active, queued.outboxID, now, "");
      markApprovalDelivered(db, active);
      return true;
    }).immediate();
    if (queued) result.queued += 1;
  } catch (error) {
    result.failed += active.length;
    const failure = classifyAgentCommunicationFailure(error);
    const reason = `${failure.code}:${failure.message}`;
    const current = db.transaction(() => {
      const current = active.filter(intent => getPiNotificationIntent(db, intent.id)?.state === "agent_pending");
      for (const intent of current) markSuppressed(db, intent, reason);
      markCoveredIntents(db, current, 0, now, reason);
      return current;
    }).immediate();
    try {
      if (current.length > 0 && queueAgentFailureFallback(db, current, now, failure.code)) result.fallback += 1;
    } catch {
      // Fallback delivery must never fail the scheduler that recorded the
      // original communication failure. The suppressed intent retains it.
    }
  }
}

export function recordOriginalNotificationLinks(db: RunnerDatabase, intents: PiNotificationIntent[]): void {
  for (const intent of intents) {
    const envelope = communicationEnvelope(intent);
    if (envelope.notificationID === "" || envelope.notificationType === "") continue;
    try {
      createExternalLink(db, {
        conversation_id: envelope.target.threadID || envelope.target.chatID || envelope.target.messageID,
        external_id: envelope.notificationID,
        external_type: envelope.notificationType,
        issue_id: intent.issue_id,
        project_id: intent.project_id,
        relationship: "notification",
        source: envelope.channel
      });
    } catch {
      // The Agent outbox link remains authoritative; this compatibility link
      // only preserves legacy producer-level replay detection.
    }
  }
}

export function notificationStillRelevant(db: RunnerDatabase, intent: PiNotificationIntent): boolean {
  const envelope = communicationEnvelope(intent);
  if (envelope.notificationType === "feishu_approval_notification") {
    return getPiApprovalRequest(db, envelope.approvalActionID)?.status === "pending";
  }
  if (envelope.notificationType === "feishu_pi_action_pending_notification") {
    const actionID = envelope.approvalActionID.replace(/^pi_action:/, "");
    return getPiAction(db, actionID)?.status === "pending";
  }
  return true;
}
