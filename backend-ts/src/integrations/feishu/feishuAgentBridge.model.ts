import type { RunnerDatabase } from "../../db/database.ts";
import type { FeishuConnectorConfig, FeishuNormalizedMessageEvent } from "./feishu.ts";
import { type FeishuMessageClient } from "./feishuClient.ts";
import { type FeishuConversationClock } from "./feishuConversationRouting.ts";
import type { FeishuIngestResult } from "./feishuIngest.ts";
import type { ChannelConnector } from "../channelConnectorContracts.ts";
import type { ContactCommandHandler } from "../../pi/contact/contactCommand.ts";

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
  steerConversation?: (conversationId: string, text: string) => Promise<boolean>;
};

export type FeishuBridgeHandleInput = { event: FeishuNormalizedMessageEvent; ingest: FeishuIngestResult };

export type FeishuBridgeHandleResult = { reason: string; replied: boolean };
