import type { RunnerDatabase } from "../../db/database.ts";
import {
  consumeFeishuPendingProjectSelection,
  type FeishuPendingProjectSelection
} from "../../db/repositories/feishuProjectSelection.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import type { FeishuConnectorConfig, FeishuNormalizedMessageEvent } from "./feishu.ts";
import {
  createFeishuMessageClient,
  type FeishuMessageClient
} from "./feishuClient.ts";
import { createFeishuChannelConnector, createFeishuImOutboundEnvelope } from "./feishuChannelConnector.ts";
import type { FeishuConversationClock } from "./feishuConversationRouting.ts";
import type { FeishuBridgeHandleResult, FeishuConversationRunner } from "./feishuAgentBridge.ts";
import type { FeishuProjectSelectionAction } from "./feishuProjectSelection.ts";
import type { ChannelConnector } from "../channelConnectorContracts.ts";
import { deliverImOutboundNow } from "../im/imOutboundDelivery.ts";
import { cleanString } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";

type FeishuProjectSelectionBridgeOptions = {
  clock?: FeishuConversationClock;
  config: () => FeishuConnectorConfig;
  connector?: ChannelConnector;
  database: RunnerDatabase;
  runConversation?: FeishuConversationRunner;
  sender?: FeishuMessageClient;
};

/** Business resolver used after either the canonical or W1 legacy token gate. */
export async function resolveFeishuProjectSelectionBusinessAction(
  options: FeishuProjectSelectionBridgeOptions,
  action: FeishuProjectSelectionAction
): Promise<FeishuBridgeHandleResult> {
  const now = options.clock?.now() ?? new Date();
  const consumed = consumeFeishuPendingProjectSelection(options.database, {
    chatId: action.chat_id,
    now,
    projectId: action.project_id,
    selectionId: action.selection_id,
    userId: action.user_id,
    userOpenId: action.user_open_id
  });
  if (consumed.status !== "consumed" || !consumed.selection) {
    const chatID = action.chat_id || consumed.selection?.chat_id || "";
    if (chatID === "") return { reason: `project_selection_${consumed.status}`, replied: false };
    await sendActionText(
      options,
      chatID,
      selectionFailureText(consumed.status, consumed.selection?.selected_project_id),
      `${action.selection_id}:${consumed.status}`
    );
    return { reason: `project_selection_${consumed.status}`, replied: true };
  }
  await sendActionText(options, action.chat_id, bt("b.integrations.feishu.feishuProjectSelectionBridge.1", { project_id: action.project_id }), action.selection_id);
  return continuePendingPrompt(options, consumed.selection, action.project_id);
}

function selectionFailureText(status: string, selectedProjectID = ""): string {
  if (status === "already_consumed") {
    return selectedProjectID === ""
      ? bt("b.integrations.feishu.feishuProjectSelectionBridge.2")
      : bt("b.integrations.feishu.feishuProjectSelectionBridge.3", { selectedProjectID });
  }
  if (status === "expired") return bt("b.integrations.feishu.feishuProjectSelectionBridge.4");
  if (status === "source_mismatch") return bt("b.integrations.feishu.feishuProjectSelectionBridge.5");
  if (status === "invalid_project") return bt("b.integrations.feishu.feishuProjectSelectionBridge.6");
  return bt("b.integrations.feishu.feishuProjectSelectionBridge.7");
}

async function continuePendingPrompt(
  options: FeishuProjectSelectionBridgeOptions,
  selection: FeishuPendingProjectSelection,
  projectId: string
): Promise<FeishuBridgeHandleResult> {
  if (!options.runConversation) return savedOnly(options, selection.chat_id, projectId);
  try {
    const runner = await options.runConversation({
      conversationId: selection.conversation_id,
      event: pendingEvent(selection),
      projectId: "",
      targetProjectId: projectId,
      targetProjectSource: "card_select",
      prompt: selection.original_prompt
    });
    if (cleanString(runner.text) !== "") await sendActionText(options, selection.chat_id, runner.text, selection.selection_id);
    return { reason: "project_selection_continued", replied: true };
  } catch (error) {
    return continueFailure(options, selection.chat_id, projectId, error);
  }
}

async function savedOnly(
  options: FeishuProjectSelectionBridgeOptions,
  chatId: string,
  projectId: string
): Promise<FeishuBridgeHandleResult> {
  await sendActionText(options, chatId, bt("b.integrations.feishu.feishuProjectSelectionBridge.8", { projectId }), `saved:${projectId}`);
  return { reason: "project_selection_saved", replied: true };
}

async function continueFailure(
  options: FeishuProjectSelectionBridgeOptions,
  chatId: string,
  projectId: string,
  error: unknown
): Promise<FeishuBridgeHandleResult> {
  await sendActionText(options, chatId, bt("b.integrations.feishu.feishuProjectSelectionBridge.9", { projectId, safeError: safeError(error) }), `failed:${projectId}`);
  return { reason: "project_selection_continue_failed", replied: true };
}

async function sendActionText(
  options: FeishuProjectSelectionBridgeOptions,
  chatId: string,
  text: string,
  correlation: string
): Promise<void> {
  const ref = `feishu-project-selection:${correlation}`;
  const connector = deliveryConnector(options);
  const envelope = createFeishuImOutboundEnvelope({
    actionGateRef: `${ref}:consumed`,
    actionID: `${ref}:reply`,
    authority: "deterministic_policy",
    correlationID: ref,
    eventRef: ref,
    idempotencyKey: `${ref}:reply:${stableTextKey(text)}`,
    operation: "message.reply",
    receiveID: chatId,
    receiveIDType: "chat_id",
    text
  });
  await deliverImOutboundNow({
    connector,
    content: text,
    database: options.database,
    envelope,
    targetChatId: chatId
  });
}

function pendingEvent(selection: FeishuPendingProjectSelection): FeishuNormalizedMessageEvent {
  const sourceID = `feishu:project-selection:${selection.selection_id}`;
  return {
    attachments: [],
    chat_id: selection.chat_id,
    chat_type: "",
    dedupe_key: sourceID,
    mentions: [],
    message_id: selection.source_message_id || selection.selection_id,
    raw_event_ref: "",
    root_id: "",
    sender: { id: selection.user_id, open_id: selection.user_open_id, tenant_key: "", type: "user" },
    source_id: sourceID,
    text: selection.original_prompt,
    thread_id: "",
    timestamp: selection.created_at
  };
}

function messageSender(options: FeishuProjectSelectionBridgeOptions): FeishuMessageClient {
  return options.sender ?? createFeishuMessageClient({ config: options.config() });
}

function deliveryConnector(options: FeishuProjectSelectionBridgeOptions): ChannelConnector {
  return options.connector ?? createFeishuChannelConnector({ config: options.config, sender: messageSender(options) });
}

function safeError(error: unknown): string {
  return redactSensitiveText(error instanceof Error ? error.message : String(error))
    .replace(/(?:\/(?:Users|home|private|var|tmp)\/[^\s"'`,;)]*)/g, "[redacted-path]");
}

function stableTextKey(value: string): string {
  let hash = 2166136261;
  for (const character of value) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(16);
}

export type { FeishuProjectSelectionAction } from "./feishuProjectSelection.ts";
