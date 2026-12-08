import type { RunnerDatabase } from "../../db/database.ts";
import {
  buildImConversationPromptProjection,
  type ImConversationPromptProjection
} from "../im/imConversationContext.ts";
import { FEISHU_CONNECTOR_ID } from "./feishuChannelConnector.ts";
import type { FeishuNormalizedMessageEvent } from "./feishu.ts";
import { cleanString } from "../../util/values.ts";

export function buildFeishuConversationPromptProjection(
  db: RunnerDatabase,
  input: { conversationId: string; event: FeishuNormalizedMessageEvent; excludeMessageIds?: string[] }
): ImConversationPromptProjection {
  return buildImConversationPromptProjection(db, {
    conversation: {
      connectorId: FEISHU_CONNECTOR_ID,
      conversationId: input.event.chat_id,
      currentMessageId: input.event.message_id,
      excludeMessageIds: input.excludeMessageIds,
      piConversationId: input.conversationId,
      threadId: cleanString(input.event.thread_id) || cleanString(input.event.root_id)
    }
  });
}
