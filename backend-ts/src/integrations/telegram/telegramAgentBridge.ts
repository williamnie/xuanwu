import type { TelegramConnectorConfig } from "./telegramTypes.ts";
import type { TelegramInboundHandler } from "./telegramReceiver.ts";
import { type ImProjectContextResult, resolveImProjectContextFromDatabase } from "../im/imProjectContext.ts";
import { type ImConversationRoute, routeImConversation } from "../im/imConversationRouting.ts";
import { type ImConversationPromptProjection, buildImConversationPromptProjection } from "../im/imConversationContext.ts";
import { type ContactCommandHandler, parseContactCommand } from "../../pi/contact/contactCommand.ts";
import type { ChannelConnector } from "../channelConnectorContracts.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { createTelegramImOutboundEnvelope, telegramConnectorTarget } from "./telegramChannelConnector.ts";
import { IM_OUTBOUND_SCHEMA_VERSION, createImOutboundEnvelope, type ImInteractionV1 } from "../im/imChannelContracts.ts";
import { deliverImOutboundNow } from "../im/imOutboundDelivery.ts";
import { listProjects } from "../../db/repositories/projects.ts";
import { createImProjectSelection, getImProjectSelection, consumeImProjectSelection } from "../../db/repositories/imProjectSelections.ts";
import { ensureImInteractionBinding } from "../../db/repositories/imInteractionBindings.ts";
import { createExternalLink, listExternalLinksByExternal } from "../../db/repositories/externalLinks.ts";
import { createHash } from "node:crypto";
import { newConversationText, bridgeErrorText } from "../feishu/feishuAgentBridge.ts";
import { notificationPresentation } from "../../notifications/notificationPresentation.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { deliverImRepliesToWork } from "../im/imThreadDelivery.ts";
import { mergeImBurstPrompt, imConversationBusyText, imLaneKey, imSteerText } from "../im/imMessageMerge.ts";
import { resolveImActionTarget } from "../im/imActionTarget.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { ingestPiGuardianEvent } from "../../pi/guardian/guardianEventIngest.ts";
import { isPiConversationBusyError } from "../../pi/runtime/piConversationBusy.ts";
import { isContactBindingCommand } from "../../pi/contact/contactBinding.ts";
import { createImConversationCoordinator } from "../im/imConversationCoordinator.ts";
import { bt } from "../../i18n/text.ts";

export type TelegramSupervisorConversation = (input: {
  channelContext: string;
  channelContextProjection?: ImConversationPromptProjection;
  conversationId: string;
  prompt: string;
  targetIssueId?: number;
  targetProjectId: string;
  targetProjectSource?: string;
  title: string;
}) => Promise<{ conversationId?: string; targetProjectId?: string; text: string }>;

export type Options = {
  config: () => TelegramConnectorConfig;
  connector: ChannelConnector;
  /** TD-6 3.4：联系我渠道的文本指令，交给 Pi 之前先试 */
  contactCommand?: ContactCommandHandler;
  database: RunnerDatabase;
  /** Quiet period before a conversation's first turn so a quick burst becomes one turn. */
  mergeWindowMs?: number;
  runSupervisorConversation?: TelegramSupervisorConversation;
  /** Inject a message into the live Supervisor turn of a conversation; true when accepted. */
  steerSupervisorConversation?: (conversationId: string, text: string, said: string) => Promise<boolean>;
};

export type BridgeInput = Parameters<TelegramInboundHandler>[0];

export type RunResult = {
  conversationId?: string;
  kind: "reply" | "selection";
  projectContext: ImProjectContextResult;
  route: ImConversationRoute;
  targetIssueId?: number;
  targetProjectId?: string;
  text: string;
};

export const REPLY_TYPE = "telegram_agent_reply";

export const ACK_TYPE = "telegram_ack_reaction";

export function prepare(options: Options, input: BridgeInput) {
  const route = routeImConversation(options.database, {
    message: input.normalized.message,
    prompt: input.normalized.prompt
  });
  const projectContext = resolveImProjectContextFromDatabase(options.database, {
    mappings: options.config().projectMappings,
    message: {
      chatId: input.normalized.message.conversation.id,
      senderId: input.normalized.message.sender.id
    },
    scopeKey: route.scopeKey,
    text: route.prompt || input.normalized.prompt
  });
  return { projectContext, route };
}

export async function sendReply(options: Options, input: BridgeInput, text: string, run: RunResult) {
  const chatId = input.normalized.message.conversation.id;
  const target = {
    connector_id: "telegram",
    conversation_id: chatId,
    ...(input.normalized.message.thread?.id ? { thread_id: input.normalized.message.thread.id } : {}),
    reply_to_message_id: input.normalized.message.message_id
  } as const;
  const envelope = createTelegramImOutboundEnvelope({
    actionGateRef: `external_events:${input.externalEventId}:reply-policy`,
    actionID: `telegram-reply:${input.normalized.message.message_id}`,
    authority: "deterministic_policy",
    correlationID: run.conversationId || run.route.conversationId,
    eventRef: `external_events:${input.externalEventId}`,
    idempotencyKey: `telegram-reply:${input.normalized.envelope.audit.idempotency_key}`,
    occurredAt: input.normalized.message.occurred_at,
    operation: "message.reply",
    target,
    text
  });
  const receipt = await deliverImOutboundNow({
    connector: options.connector,
    content: text,
    database: options.database,
    envelope,
    externalEventId: input.externalEventId,
    targetChatId: chatId,
    targetMessageId: input.normalized.message.message_id,
    targetThreadId: input.normalized.message.thread?.id
  });
  recordLink(options.database, input, run, receipt.provider_request_ref, REPLY_TYPE, "agent_reply");
  return { reason: "agent_reply_sent", replied: true };
}

export async function acknowledge(options: Options, input: BridgeInput): Promise<void> {
  if (linked(options.database, input, ACK_TYPE, "ack_reaction")) return;
  try {
    const chatId = input.normalized.message.conversation.id;
    const envelope = createTelegramImOutboundEnvelope({
      actionGateRef: `external_events:${input.externalEventId}:ack-policy`,
      actionID: `telegram-ack:${input.normalized.message.message_id}`,
      authority: "deterministic_policy",
      correlationID: input.normalized.envelope.event_id,
      eventRef: `external_events:${input.externalEventId}`,
      idempotencyKey: `telegram-ack:${input.normalized.envelope.audit.idempotency_key}`,
      occurredAt: input.normalized.message.occurred_at,
      operation: "reaction.add",
      reaction: "OK",
      target: { connector_id: "telegram", conversation_id: chatId, reply_to_message_id: input.normalized.message.message_id }
    });
    const receipt = await deliverImOutboundNow({
      connector: options.connector,
      content: "[reaction:OK]",
      database: options.database,
      envelope,
      externalEventId: input.externalEventId,
      targetChatId: chatId,
      targetMessageId: input.normalized.message.message_id
    });
    createExternalLink(options.database, {
      conversation_id: `telegram:${input.normalized.message.message_id}`,
      external_event_id: input.externalEventId,
      external_id: input.normalized.message.message_id,
      external_type: ACK_TYPE,
      loop_run_id: `telegram:${receipt.provider_request_ref}`,
      relationship: "ack_reaction",
      source: "telegram"
    });
  } catch {
    // Telegram reactions are optional and never block the Supervisor turn.
  }
}

export async function sendSelection(options: Options, input: BridgeInput, run: RunResult) {
  const now = new Date();
  const selectionId = stableSelectionId(input.normalized.envelope.audit.idempotency_key);
  const expiresAt = new Date(now.getTime() + 10 * 60_000).toISOString();
  const chatId = input.normalized.message.conversation.id;
  const projects = new Map(listProjects(options.database).map((project) => [project.id, project.name]));
  const actions = run.projectContext.candidates.map((projectId, index) => ({
    action_id: `project_${index}`,
    label: projects.get(projectId) || projectId,
    style: index === 0 ? "primary" as const : "default" as const
  }));
  const { binding, selection } = options.database.transaction(() => {
    const selection = getImProjectSelection(options.database, selectionId) ?? createImProjectSelection(options.database, {
        candidates: run.projectContext.candidates,
        chatId,
        connectorId: "telegram",
        conversationId: run.route.conversationId,
        expiresAt,
        originalPrompt: run.route.prompt || input.normalized.prompt,
        scopeKey: run.route.scopeKey,
        selectionId,
        sourceMessageId: input.normalized.message.message_id,
        userId: input.normalized.message.sender.id,
        userOpenId: ""
      }, now);
    const binding = ensureImInteractionBinding(options.database, {
      actionKind: "project_selection",
      actionRef: `im_project_selections:${selection.selection_id}`,
      actions: actions.map((action, index) => ({ action_id: action.action_id, value: selection.candidates[index]! })),
      actor: { id: input.normalized.message.sender.id },
      connectorId: "telegram",
      conversationId: chatId,
      expiresAt: selection.expires_at,
      revision: 1,
      scopeKey: run.route.scopeKey,
      sourceMessageId: input.normalized.message.message_id
    }, now);
    return { binding, selection };
  }).immediate();
  const interaction: ImInteractionV1 = {
    actions,
    body: bt("b.integrations.telegram.telegramAgentBridge.1"),
    expires_at: selection.expires_at,
    interaction_id: binding.interaction_id,
    kind: "choice",
    revision: binding.revision,
    schema_version: "xuanwu.im-interaction.v1",
    title: bt("b.integrations.telegram.telegramAgentBridge.2")
  };
  const target = {
    connector_id: "telegram",
    conversation_id: chatId,
    reply_to_message_id: input.normalized.message.message_id,
    ...(input.normalized.message.thread?.id ? { thread_id: input.normalized.message.thread.id } : {})
  } as const;
  const envelope = createImOutboundEnvelope({
    actionGateRef: `im_project_selections:${selection.selection_id}:pending`,
    actionID: `telegram-project-selection:${selection.selection_id}`,
    authority: "deterministic_policy",
    correlationID: run.route.conversationId,
    eventRef: `external_events:${input.externalEventId}`,
    idempotencyKey: `telegram-project-selection:${selection.selection_id}`,
    payload: { interaction, operation: "interaction.send", schema_version: IM_OUTBOUND_SCHEMA_VERSION, target },
    target: telegramConnectorTarget(chatId)
  });
  const receipt = await deliverImOutboundNow({
    connector: options.connector,
    content: run.text,
    database: options.database,
    envelope,
    externalEventId: input.externalEventId,
    targetChatId: chatId,
    targetMessageId: input.normalized.message.message_id
  });
  recordLink(options.database, input, run, receipt.provider_request_ref, REPLY_TYPE, "agent_reply");
  return { reason: "project_selection_prompted", replied: true };
}

export function linked(db: RunnerDatabase, input: BridgeInput, externalType: string, relationship: string): boolean {
  return listExternalLinksByExternal(db, {
    externalID: input.normalized.message.message_id,
    externalType,
    limit: 1,
    source: "telegram"
  }).some((item) => item.relationship === relationship);
}

export function recordLink(db: RunnerDatabase, input: BridgeInput, run: RunResult, providerRef: string, externalType: string, relationship: string): void {
  createExternalLink(db, {
    conversation_id: run.conversationId || run.route.conversationId,
    external_event_id: input.externalEventId,
    external_id: input.normalized.message.message_id,
    external_type: externalType,
    issue_id: run.targetIssueId ?? 0,
    loop_run_id: `telegram:${providerRef}`,
    project_id: run.targetProjectId || "",
    relationship,
    source: "telegram"
  });
}

export function stableSelectionId(idempotencyKey: string): string {
  return `tg_${createHash("sha256").update(`telegram-project-selection:${idempotencyKey}`).digest("base64url").slice(0, 22)}`;
}

/** Messages folded into a replied turn count as answered, so a redelivery does not start another turn. */
export function recordMergedReplies(db: RunnerDatabase, merged: BridgeInput[], run: RunResult): void {
  for (const input of merged) {
    recordLink(db, input, run, `merged:${run.conversationId || run.route.conversationId}`, REPLY_TYPE, "agent_reply");
  }
}

export async function runConversation(
  options: Options,
  input: BridgeInput,
  route: ImConversationRoute,
  projectContext: ImProjectContextResult,
  merged: BridgeInput[] = []
): Promise<RunResult> {
  const resolvedProject = projectContext.status === "resolved" ? projectContext.projectId : "";
  if (route.isNewCommand && route.prompt === "") {
    return { kind: "reply", projectContext, route, targetProjectId: resolvedProject, text: newConversationText(options.database) };
  }
  const command = await options.contactCommand?.({
    channel: "telegram",
    chatID: input.normalized.message.conversation.id,
    chatType: input.update.message?.chat.type,
    senderIDs: [input.normalized.message.sender.id],
    text: input.normalized.message.text
  });
  if (command?.handled) return { kind: "reply", projectContext, route, targetProjectId: resolvedProject, text: command.reply };
  if (projectContext.status === "ambiguous") {
    return { kind: "selection", projectContext, route, text: projectSelectionText(options.database) };
  }
  try {
    if (!options.runSupervisorConversation) throw new Error("Xuanwu Supervisor conversation provider is unavailable");
    // The newest message decides the target; older burst messages only fill in a reply-to target it lacks.
    const target = [input, ...[...merged].reverse()].map((item) => resolveImActionTarget(options.database, {
      connectorId: "telegram",
      conversationId: item.normalized.message.conversation.id,
      repliedMessageId: id(item.update.message?.reply_to_message?.message_id),
      text: item === input ? route.prompt || item.normalized.prompt : item.normalized.prompt
    })).find((item) => item.source !== "none") ?? resolveImActionTarget(options.database, {
      connectorId: "telegram",
      conversationId: input.normalized.message.conversation.id,
      repliedMessageId: id(input.update.message?.reply_to_message?.message_id),
      text: route.prompt || input.normalized.prompt
    });
    // Replies to a Work notification are delivered to that Work deterministically;
    // the Supervisor turn below still answers the user and decides any action.
    const repliedIssue = deliverImRepliesToWork(options.database, "telegram", [...merged, input].map((item) => ({
      author: item.normalized.message.sender.id,
      messageId: item.normalized.message.message_id,
      repliedMessageIds: [id(item.update.message?.reply_to_message?.message_id)],
      text: item === input ? route.prompt || item.normalized.prompt : item.normalized.prompt
    })));
    const repliedProject = target.source === "none" && repliedIssue > 0 ? getIssue(options.database, repliedIssue)?.project_id ?? "" : "";
    const targetProjectId = target.projectID || repliedProject || resolvedProject;
    const projection = buildImConversationPromptProjection(options.database, {
        conversation: {
          connectorId: "telegram",
          conversationId: input.normalized.message.conversation.id,
          currentMessageId: input.normalized.message.message_id,
          excludeMessageIds: merged.map((item) => item.normalized.message.message_id),
          piConversationId: route.conversationId,
          threadId: input.normalized.message.thread?.id ?? ""
        }
      });
    const result = await options.runSupervisorConversation({
      channelContext: projection.prompt,
      channelContextProjection: projection,
      conversationId: route.conversationId,
      prompt: mergeImBurstPrompt([
        ...merged.map((item) => ({ messageId: item.normalized.message.message_id, text: item.normalized.prompt })),
        { messageId: input.normalized.message.message_id, text: route.prompt || input.normalized.prompt }
      ]) || "[Telegram attachment message]",
      targetIssueId: target.issueID || repliedIssue || undefined,
      targetProjectId,
      targetProjectSource: target.source !== "none"
        ? `${target.source}:${target.sourceRef}`
        : repliedProject ? `replied_work_thread:${repliedIssue}` : projectContext.source,
      title: `Telegram · ${input.normalized.message.conversation.id}`
    });
    return {
      ...result,
      kind: "reply",
      projectContext,
      route,
      targetIssueId: target.issueID || repliedIssue || undefined,
      targetProjectId: result.targetProjectId ?? targetProjectId
    };
  } catch (error) {
    if (isPiConversationBusyError(error)) {
      return { kind: "reply", projectContext, route, text: imConversationBusyText(notificationPresentation(options.database)) };
    }
    const message = safeError(error);
    ingestPiGuardianEvent(options.database, {
      eventType: "guardian.pi_supervisor.unavailable",
      idempotencyKey: `guardian.pi_supervisor.unavailable:telegram:${input.normalized.message.message_id}`,
      normalizedPayload: {
        channel: "telegram",
        conversation_id: route.conversationId,
        error: message,
        source_message_id: input.normalized.message.message_id
      },
      projectID: resolvedProject,
      severity: "urgent",
      source: "supervisor",
      sourceEventID: `external_events:${input.externalEventId}`
    });
    return { kind: "reply", projectContext, route, text: bridgeErrorText(options.database, message) };
  }
}

export async function resolveProjectSelection(options: Options, input: {
  callbackId: string; chatId: string; messageId: string; projectId: string; selectionId: string; threadId: string; userId: string;
}) {
  const result = consumeImProjectSelection(options.database, {
    chatId: input.chatId,
    connectorId: "telegram",
    now: new Date(),
    projectId: input.projectId,
    selectionId: input.selectionId,
    userId: input.userId,
    userOpenId: ""
  });
  if (result.status !== "consumed" || !result.selection) return { ok: false, status: `project_selection_${result.status}` };
  const selection = result.selection;
  await sendStandaloneText(
    options,
    selection.chat_id,
    projectSelectedText(options.database, input.projectId),
    `${input.callbackId}:selected`,
    input.threadId
  );
  if (!options.runSupervisorConversation) return { ok: true, status: "project_selection_saved" };
  try {
    const projection = buildImConversationPromptProjection(options.database, {
        conversation: {
          connectorId: "telegram",
          conversationId: selection.chat_id,
          currentMessageId: selection.source_message_id,
          piConversationId: selection.conversation_id,
          threadId: input.threadId
        }
      });
    const reply = await options.runSupervisorConversation({
      channelContext: projection.prompt,
      channelContextProjection: projection,
      conversationId: selection.conversation_id,
      prompt: selection.original_prompt,
      targetProjectId: input.projectId,
      targetProjectSource: "interaction_select",
      title: `Telegram · ${selection.chat_id}`
    });
    if (reply.text.trim()) await sendStandaloneText(options, selection.chat_id, reply.text, `${input.callbackId}:continued`, input.threadId);
    return { ok: true, status: "project_selection_continued" };
  } catch (error) {
    await sendStandaloneText(
      options,
      selection.chat_id,
      projectSelectionErrorText(options.database, input.projectId, safeError(error)),
      `${input.callbackId}:failed`,
      input.threadId
    );
    return { ok: false, status: "project_selection_continue_failed" };
  }
}

export function projectSelectionText(db: RunnerDatabase): string {
  const presentation = notificationPresentation(db);
  return presentation.language === "en-US"
    ? `${presentation.display_name}: Choose the project for this request.`
    : bt("b.integrations.telegram.telegramAgentBridge.3", { display_name: presentation.display_name });
}

export function projectSelectedText(db: RunnerDatabase, projectID: string): string {
  const presentation = notificationPresentation(db);
  return presentation.language === "en-US"
    ? `${presentation.display_name}: I will use ${projectID} for your previous request.`
    : bt("b.integrations.telegram.telegramAgentBridge.4", { display_name: presentation.display_name, projectID });
}

export function projectSelectionErrorText(db: RunnerDatabase, projectID: string, error: string): string {
  const presentation = notificationPresentation(db);
  return presentation.language === "en-US"
    ? `${presentation.display_name}: ${projectID} was selected, but I could not continue: ${error}.`
    : bt("b.integrations.telegram.telegramAgentBridge.5", { display_name: presentation.display_name, projectID, error });
}

export async function sendStandaloneText(options: Options, chatId: string, text: string, key: string, threadId = ""): Promise<void> {
  const target = {
    connector_id: "telegram",
    conversation_id: chatId,
    ...(threadId ? { thread_id: threadId } : {})
  } as const;
  const envelope = createTelegramImOutboundEnvelope({
    actionGateRef: `telegram-interaction:${key}`,
    actionID: `telegram-interaction-reply:${key}`,
    authority: "deterministic_policy",
    correlationID: `telegram-interaction:${key}`,
    eventRef: `telegram-interaction:${key}`,
    idempotencyKey: `telegram-interaction-reply:${key}`,
    operation: "message.reply",
    target,
    text
  });
  await deliverImOutboundNow({ connector: options.connector, content: text, database: options.database, envelope, targetChatId: chatId });
}

export function safeError(error: unknown): string {
  return redactSensitiveText(error instanceof Error ? error.message : String(error))
    .replace(/(?:\/(?:Users|home|private|var|tmp)\/[^\s"'`,;)]*)/g, "[redacted-path]");
}

export function id(value: unknown): string {
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return typeof value === "string" ? value.trim() : "";
}

export function createTelegramAgentBridge(options: Options) {
  const coordinator = createImConversationCoordinator<BridgeInput, {
    projectContext: ImProjectContextResult;
    route: ImConversationRoute;
  }, RunResult>({
    acknowledge: (input) => isContactBindingCommand(input.normalized.message.text)
      ? Promise.resolve()
      : acknowledge(options, input),
    alreadyHandled: (input) => linked(options.database, input, REPLY_TYPE, "agent_reply"),
    dedupeKey: (input) => input.normalized.envelope.audit.idempotency_key,
    // A contact command ("批准 12") must run as itself, never be steered into or merged with a Supervisor turn.
    laneKey: (input, prepared) => imLaneKey(prepared.route.conversationId, input.normalized.message.message_id,
      Boolean(options.contactCommand) && (parseContactCommand(input.normalized.message.text) !== null || isContactBindingCommand(input.normalized.message.text))),
    mergeWindowMs: options.mergeWindowMs,
    policy: (input) => input.normalized.attention.decision === "ignore" ? "ignored_by_attention" : "",
    prepare: (input) => prepare(options, input),
    reply: async (input, run, merged) => {
      const result = run.kind === "selection"
        ? await sendSelection(options, input, run)
        : await sendReply(options, input, run.text, run);
      if (result.replied) recordMergedReplies(options.database, merged, run);
      return result;
    },
    run: (input, prepared, merged) => runConversation(options, input, prepared.route, prepared.projectContext, merged),
    steer: async (input, prepared) => {
      if (!options.steerSupervisorConversation || prepared.route.isNewCommand) return false;
      if (prepared.projectContext.status === "ambiguous") return false;
      const text = prepared.route.prompt || input.normalized.prompt;
      if (text.trim() === "") return false;
      return options.steerSupervisorConversation(prepared.route.conversationId, imSteerText({
        messageId: input.normalized.message.message_id,
        text
      }), text);
    },
    text: (run) => run.text
  });
  return {
    handle: (input: BridgeInput) => coordinator.handle(input),
    presentInteractionResult: (input: { callbackId: string; chatId: string; text: string; threadId: string }) =>
      sendStandaloneText(options, input.chatId, input.text, `${input.callbackId}:result`, input.threadId),
    resolveProjectSelection: (input: {
      callbackId: string; chatId: string; messageId: string; projectId: string; selectionId: string; threadId: string; userId: string;
    }) => resolveProjectSelection(options, input)
  };
}
