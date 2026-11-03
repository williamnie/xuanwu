import type { RunnerDatabase } from "../../db/database.ts";
import type { ChannelConnector } from "../channelConnectorContracts.ts";
import { type ImConversationPromptProjection } from "../im/imConversationContext.ts";
import { type ImConversationRoute } from "../im/imConversationRouting.ts";
import { type ImProjectContextResult } from "../im/imProjectContext.ts";
import type { TelegramInboundHandler } from "./telegramReceiver.ts";
import type { TelegramConnectorConfig } from "./telegramTypes.ts";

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
  database: RunnerDatabase;
  /** Quiet period before a conversation's first turn so a quick burst becomes one turn. */
  mergeWindowMs?: number;
  runSupervisorConversation?: TelegramSupervisorConversation;
  /** Inject a message into the live Supervisor turn of a conversation; true when accepted. */
  steerSupervisorConversation?: (conversationId: string, text: string) => Promise<boolean>;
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
