import { type ContactCommandHandler, parseContactCommand } from "../../pi/contact/contactCommand.ts";
import type { ChannelConnector } from "../channelConnectorContracts.ts";
import type { FeishuIngestResult } from "./feishuIngest.ts";
import { type FeishuConversationClock, routeFeishuConversation, type FeishuConversationRoute } from "./feishuConversationRouting.ts";
import { type FeishuMessageClient, createFeishuMessageClient, type FeishuTextMessageResult } from "./feishuClient.ts";
import type { FeishuConnectorConfig, FeishuNormalizedMessageEvent } from "./feishu.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { cleanString } from "../../util/values.ts";
import { deliverImOutboundNow } from "../im/imOutboundDelivery.ts";
import { createFeishuChannelConnector, createFeishuImOutboundEnvelope } from "./feishuChannelConnector.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { createExternalLink, listExternalLinksByExternal } from "../../db/repositories/externalLinks.ts";
import { resolveImProjectContextFromDatabase, type ImProjectContextResult } from "../im/imProjectContext.ts";
import { notificationPresentation } from "../../notifications/notificationPresentation.ts";
import { createImConversationCoordinator } from "../im/imConversationCoordinator.ts";
import { resolveFeishuActionTarget } from "./feishuActionTarget.ts";
import { ingestPiGuardianEvent } from "../../pi/guardian/guardianEventIngest.ts";
import { resolveFeishuProjectSelectionBusinessAction, type FeishuProjectSelectionAction } from "./feishuProjectSelectionBridge.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { deliverImRepliesToWork } from "../im/imThreadDelivery.ts";
import { isContactBindingCommand } from "../../pi/contact/contactBinding.ts";
import { imConversationBusyText, imLaneKey, imSteerText, mergeImBurstPrompt } from "../im/imMessageMerge.ts";
import { isPiConversationBusyError } from "../../pi/runtime/piConversationBusy.ts";
import { bt } from "../../i18n/text.ts";

export type FeishuConversationRunner = (input: FeishuRunnerInput) => Promise<FeishuRunnerResult>;

export type FeishuRunnerInput = {
  conversationId: string;
  event: FeishuNormalizedMessageEvent;
  /** Older burst messages merged into `prompt`; excluded from the context projection. */
  mergedMessageIds?: string[];
  prompt: string;
  projectId: string;
  targetProjectId?: string;
  targetProjectSource?: string;
  targetIssueId?: number;
};

export type FeishuRunnerResult = {
  conversationId?: string;
  projectId?: string;
  targetProjectId?: string;
  text: string;
};

export type FeishuAgentBridgeOptions = {
  clock?: FeishuConversationClock;
  config: () => FeishuConnectorConfig;
  connector?: ChannelConnector;
  /** TD-6 3.4：联系我渠道的文本指令，交给 Pi 之前先试 */
  contactCommand?: ContactCommandHandler;
  database: RunnerDatabase;
  /** Quiet period before a conversation's first turn so a quick burst becomes one turn. */
  mergeWindowMs?: number;
  runConversation?: FeishuConversationRunner;
  sender?: FeishuMessageClient;
  /** Inject a message into the live Supervisor turn of a conversation; true when accepted. */
  steerConversation?: (conversationId: string, text: string, said: string) => Promise<boolean>;
};

export type FeishuBridgeHandleInput = { event: FeishuNormalizedMessageEvent; ingest: FeishuIngestResult };

export type FeishuBridgeHandleResult = { reason: string; replied: boolean };

export const REPLY_LINK_TYPE = "feishu_agent_reply", REPLY_RELATIONSHIP = "agent_reply";

export const ACK_LINK_TYPE = "feishu_ack_reaction", ACK_RELATIONSHIP = "ack_reaction";

export const ACK_REACTION_EMOJI_TYPE = "OK";

export function messageSender(options: FeishuAgentBridgeOptions): FeishuMessageClient {
  return options.sender ?? createFeishuMessageClient({ config: options.config() });
}

export function deliveryConnector(options: FeishuAgentBridgeOptions): ChannelConnector {
  return options.connector ?? createFeishuChannelConnector({ config: options.config, sender: messageSender(options) });
}

export async function sendAckReaction(
  options: FeishuAgentBridgeOptions,
  input: FeishuBridgeHandleInput
): Promise<void> {
  if (options.connector) {
    if (!options.connector.manifest.capabilities.some((capability) => capability.id === "reaction.add")) return;
  } else if (!messageSender(options).addMessageReaction) return;
  if (alreadyAcknowledged(options.database, input.event)) return;
  try {
    const eventRef = input.ingest.event_id > 0 ? `external_events:${input.ingest.event_id}` : input.event.dedupe_key;
    const connector = deliveryConnector(options);
    const envelope = createFeishuImOutboundEnvelope({
      actionGateRef: `${eventRef}:ack-policy`,
      actionID: `feishu-ack:${input.event.message_id}`,
      authority: "deterministic_policy",
      correlationID: input.event.dedupe_key,
      eventRef,
      idempotencyKey: `feishu-ack:${input.event.dedupe_key}`,
      occurredAt: input.event.timestamp,
      operation: "reaction.add",
      reaction: ACK_REACTION_EMOJI_TYPE,
      receiveID: input.event.chat_id,
      receiveIDType: "chat_id",
      replyToMessageID: input.event.message_id
    });
    const receipt = await deliverImOutboundNow({
      connector,
      content: `[reaction:${ACK_REACTION_EMOJI_TYPE}]`,
      database: options.database,
      envelope,
      externalEventId: input.ingest.event_id,
      targetChatId: input.event.chat_id,
      targetMessageId: input.event.message_id,
      targetThreadId: input.event.thread_id || input.event.root_id
    });
    createExternalLink(options.database, {
      conversation_id: fallbackConversationID(input.event),
      external_event_id: input.ingest.event_id,
      external_id: input.event.message_id,
      external_type: ACK_LINK_TYPE,
      loop_run_id: `feishu_reaction:${receipt.provider_request_ref}`,
      relationship: ACK_RELATIONSHIP,
      source: "feishu"
    });
  } catch (error) {
    console.warn(JSON.stringify({
      action: "feishu_ack_reaction",
      error: safeError(error),
      ok: false
    }));
  }
}

export function replyPolicy(input: FeishuBridgeHandleInput): string {
  const decision = attentionDecision(input.ingest);
  if (input.event.chat_id === "") return "missing_chat_id";
  if (decision === "ignore") return "ignored_by_attention";
  return "";
}

export function conversationRoute(
  options: FeishuAgentBridgeOptions,
  input: FeishuBridgeHandleInput
): FeishuConversationRoute {
  return routeFeishuConversation(options.database, {
    clock: options.clock,
    event: input.event,
    prompt: input.event.text || "[Feishu attachment message]"
  });
}

export function projectContextForRoute(
  options: FeishuAgentBridgeOptions,
  input: FeishuBridgeHandleInput,
  route: FeishuConversationRoute
): ImProjectContextResult {
  return resolveImProjectContextFromDatabase(options.database, {
    mappings: options.config().projectMappings,
    message: {
      chatId: input.event.chat_id,
      senderId: input.event.sender.id,
      senderOpenId: input.event.sender.open_id
    },
    scopeKey: route.scopeKey,
    text: route.prompt || input.event.text
  });
}

export function attentionDecision(input: FeishuIngestResult): string {
  const summary = input.normalized_summary;
  const decision = summary.attention_decision;
  if (!decision || typeof decision !== "object" || Array.isArray(decision)) return "";
  return cleanString((decision as Record<string, unknown>).decision);
}

export function alreadyReplied(db: RunnerDatabase, event: FeishuNormalizedMessageEvent): boolean {
  return listExternalLinksByExternal(db, {
    externalID: event.message_id,
    externalType: REPLY_LINK_TYPE,
    limit: 1,
    source: "feishu"
  }).some((item) => item.relationship === REPLY_RELATIONSHIP);
}

export function alreadyAcknowledged(db: RunnerDatabase, event: FeishuNormalizedMessageEvent): boolean {
  return listExternalLinksByExternal(db, {
    externalID: event.message_id,
    externalType: ACK_LINK_TYPE,
    limit: 1,
    source: "feishu"
  }).some((item) => item.relationship === ACK_RELATIONSHIP);
}

export function replyDedupeKey(event: FeishuNormalizedMessageEvent): string {
  return cleanString(event.dedupe_key) || `feishu:message:${cleanString(event.message_id)}`;
}

export function recordReplyLink(
  db: RunnerDatabase,
  input: FeishuBridgeHandleInput,
  runner: FeishuRunnerResult,
  sent: FeishuTextMessageResult
): void {
  createExternalLink(db, {
    conversation_id: cleanString(runner.conversationId) || fallbackConversationID(input.event),
    external_event_id: input.ingest.event_id,
    external_id: input.event.message_id,
    external_type: REPLY_LINK_TYPE,
    loop_run_id: `feishu_reply:${sent.messageId}`,
    project_id: cleanString(runner.targetProjectId) || cleanString(runner.projectId),
    relationship: REPLY_RELATIONSHIP,
    source: "feishu"
  });
}

export function fallbackConversationID(event: FeishuNormalizedMessageEvent): string {
  return `feishu:${event.message_id}`;
}

export function safeError(error: unknown): string {
  return redactSensitiveText(error instanceof Error ? error.message : String(error))
    .replace(/(?:\/(?:Users|home|private|var|tmp)\/[^\s"'`,;)]*)/g, "[redacted-path]");
}

export function createFeishuAgentBridge(options: FeishuAgentBridgeOptions) {
  const coordinator = createImConversationCoordinator<
    FeishuBridgeHandleInput,
    { projectContext: ImProjectContextResult; route: FeishuConversationRoute },
    FeishuRunnerResult
  >({
    acknowledge: (input) => isContactBindingCommand(input.event.text)
      ? Promise.resolve()
      : sendAckReaction(options, input),
    alreadyHandled: (input) => alreadyReplied(options.database, input.event),
    dedupeKey: (input) => replyDedupeKey(input.event),
    // A contact command ("批准 12") must run as itself, never be steered into or merged with a Supervisor turn.
    laneKey: (input, prepared) => imLaneKey(prepared.route.conversationId, input.event.message_id,
      Boolean(options.contactCommand) && (parseContactCommand(input.event.text) !== null || isContactBindingCommand(input.event.text))),
    mergeWindowMs: options.mergeWindowMs,
    policy: replyPolicy,
    prepare: (input) => {
      const route = conversationRoute(options, input);
      return { projectContext: projectContextForRoute(options, input, route), route };
    },
    reply: async (input, runner, merged) => {
      const result = await sendReply(options, input, cleanString(runner.text), runner, "agent_reply_sent");
      if (result.replied) {
        for (const item of merged) {
          recordReplyLink(options.database, item, runner, { messageId: `merged:${cleanString(runner.conversationId) || fallbackConversationID(input.event)}` });
        }
      }
      return result;
    },
    run: (input, prepared, merged) => runnerReply(options, input, prepared.route, prepared.projectContext, merged),
    steer: async (input, prepared) => {
      if (!options.steerConversation || prepared.route.isNewCommand) return false;
      const text = prepared.route.prompt || input.event.text;
      if (cleanString(text) === "") return false;
      return options.steerConversation(prepared.route.conversationId, imSteerText({ messageId: input.event.message_id, text }), text);
    },
    text: (runner) => runner.text
  });
  return {
    handle: (input: FeishuBridgeHandleInput) => coordinator.handle(input),
    resolveProjectSelectionAction: (action: FeishuProjectSelectionAction) =>
      resolveFeishuProjectSelectionBusinessAction(options, action)
  };
}

export async function sendReply(
  options: FeishuAgentBridgeOptions,
  input: FeishuBridgeHandleInput,
  text: string,
  runner: FeishuRunnerResult,
  reason: string
): Promise<FeishuBridgeHandleResult> {
  const eventRef = input.ingest.event_id > 0 ? `external_events:${input.ingest.event_id}` : input.event.dedupe_key;
  const connector = deliveryConnector(options);
  const envelope = createFeishuImOutboundEnvelope({
    actionGateRef: `${eventRef}:reply-policy`,
    actionID: `feishu-reply:${input.event.message_id}`,
    authority: "deterministic_policy",
    correlationID: cleanString(runner.conversationId) || fallbackConversationID(input.event),
    eventRef,
    idempotencyKey: `feishu-reply:${input.event.dedupe_key}`,
    occurredAt: input.event.timestamp,
    operation: "message.reply",
    receiveID: input.event.chat_id,
    receiveIDType: "chat_id",
    text
  });
  const receipt = await deliverImOutboundNow({
    connector,
    content: text,
    database: options.database,
    envelope,
    externalEventId: input.ingest.event_id,
    targetChatId: input.event.chat_id,
    targetMessageId: input.event.message_id,
    targetThreadId: input.event.thread_id || input.event.root_id
  });
  const sent: FeishuTextMessageResult = {
    messageId: receipt.provider_request_ref
  };
  recordReplyLink(options.database, input, runner, sent);
  return { reason, replied: true };
}

export async function runnerReply(
  options: FeishuAgentBridgeOptions,
  input: FeishuBridgeHandleInput,
  route: FeishuConversationRoute,
  projectContext: ImProjectContextResult,
  merged: FeishuBridgeHandleInput[] = []
): Promise<FeishuRunnerResult> {
  try {
    const targetProjectId = resolvedProjectId(projectContext);
    if (route.isNewCommand && route.prompt === "") {
      return { conversationId: route.conversationId, projectId: "", targetProjectId, text: newConversationText(options.database) };
    }
    const command = await options.contactCommand?.({
      channel: "feishu",
      chatID: input.event.chat_id,
      chatType: input.event.chat_type,
      senderIDs: [input.event.sender.open_id ?? "", input.event.sender.id],
      text: input.event.text
    });
    if (command?.handled) return { conversationId: route.conversationId, projectId: "", targetProjectId, text: command.reply };
    if (!options.runConversation) {
      throw new Error("Xuanwu Supervisor conversation provider is unavailable");
    }
    const prompt = mergeImBurstPrompt([
      ...merged.map((item) => ({ messageId: item.event.message_id, text: item.event.text })),
      { messageId: input.event.message_id, text: route.prompt || input.event.text }
    ]) || "[Feishu attachment message]";
    // The newest message decides the target; older burst messages only fill in a reply-to target it lacks.
    const actionTarget = [input, ...[...merged].reverse()]
      .map((item) => resolveFeishuActionTarget(options.database, item.event))
      .find((item) => item.source !== "none") ?? resolveFeishuActionTarget(options.database, input.event);
    // Replies to a Work notification are delivered to that Work deterministically;
    // the Supervisor turn below still answers the user and decides any action.
    const repliedIssue = deliverImRepliesToWork(options.database, "feishu", [...merged, input].map((item) => ({
      author: item.event.sender.open_id || item.event.sender.id,
      messageId: item.event.message_id,
      repliedMessageIds: [item.event.thread_id, item.event.root_id],
      text: item === input ? route.prompt || item.event.text : item.event.text
    })));
    const repliedProject = actionTarget.source === "none" && repliedIssue > 0 ? getIssue(options.database, repliedIssue)?.project_id ?? "" : "";
    const resolvedTargetProjectID = actionTarget.projectID || repliedProject || targetProjectId;
    const result = await options.runConversation({
      conversationId: route.conversationId,
      event: input.event,
      mergedMessageIds: merged.map((item) => item.event.message_id),
      projectId: "",
      targetProjectId: resolvedTargetProjectID,
      targetProjectSource: actionTarget.source !== "none"
        ? `${actionTarget.source}:${actionTarget.sourceRef}`
        : repliedProject ? `replied_work_thread:${repliedIssue}` : projectContext.source,
      targetIssueId: actionTarget.issueID || repliedIssue || undefined,
      prompt
    });
    return { ...result, projectId: "", targetProjectId: resolvedTargetProjectID, text: result.text };
  } catch (error) {
    if (isPiConversationBusyError(error)) {
      return { conversationId: route.conversationId, text: imConversationBusyText(notificationPresentation(options.database)) };
    }
    const message = safeError(error);
    ingestPiGuardianEvent(options.database, {
      eventType: "guardian.pi_supervisor.unavailable",
      idempotencyKey: `guardian.pi_supervisor.unavailable:feishu:${input.event.message_id}`,
      normalizedPayload: {
        channel: "feishu",
        conversation_id: route.conversationId,
        error: message,
        source_message_id: input.event.message_id
      },
      projectID: resolvedProjectId(projectContext),
      severity: "urgent",
      source: "supervisor",
      sourceEventID: input.ingest.event_id > 0
        ? `external_events:${input.ingest.event_id}`
        : input.event.dedupe_key
    });
    return {
      conversationId: fallbackConversationID(input.event),
      text: bridgeErrorText(options.database, message)
    };
  }
}

export function newConversationText(db: RunnerDatabase): string {
  const presentation = notificationPresentation(db);
  return presentation.language === "en-US"
    ? `${presentation.display_name}: A fresh conversation is ready. Send the next message when you are ready.`
    : bt("b.integrations.feishu.feishuAgentBridge.1", { display_name: presentation.display_name });
}

export function bridgeErrorText(db: RunnerDatabase, error: string): string {
  const presentation = notificationPresentation(db);
  return presentation.language === "en-US"
    ? `${presentation.display_name} could not hand this request to Runner: ${error}. Try again later, or include the project name and goal.`
    : bt("b.integrations.feishu.feishuAgentBridge.2", { display_name: presentation.display_name, error });
}

export function resolvedProjectId(context: ImProjectContextResult): string {
  return context.status === "resolved" ? context.projectId : "";
}
