import type { RunnerDatabase } from "../../db/database.ts";
import type { EventBus } from "../../events/bus.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { feishuConnectorStatus, normalizeFeishuMessageEvent, type FeishuConnectorConfig } from "./feishu.ts";
import type { createFeishuAgentBridge } from "./feishuAgentBridge.ts";
import { projectSelectionCallbackAcceptedBody } from "./feishuCardCallbackResponse.ts";
import { ingestFeishuMessageEvent, publishFeishuAudit, rawPayloadRef } from "./feishuIngest.ts";
import { normalizeFeishuProjectSelectionAction } from "./feishuProjectSelection.ts";
import { normalizeFeishuApprovalAction } from "./feishuApprovalCards.ts";
import { normalizeFeishuPiActionCardAction } from "./feishuPiActionCards.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../../providers/types.ts";
import {
  normalizeFeishuImInteraction,
  resolveFeishuImInteraction,
  resolveLegacyFeishuApprovalInteraction,
  resolveLegacyFeishuPiActionInteraction,
  resolveLegacyFeishuProjectSelectionInteraction
} from "./feishuInteractionAdapter.ts";
import type { ImInteractionHandleResult } from "../im/imInteractionService.ts";
import { cleanString } from "../../util/values.ts";

export type FeishuReceiverStatus = {
  connected: boolean;
  last_error: string;
  last_event_at: string;
  receive_mode: "websocket" | "callback";
  reconnect_attempts: number;
  state: "disabled" | "connecting" | "connected" | "reconnecting" | "failed";
};

export type FeishuWsFactory = (input: {
  onCardAction: (event: unknown) => Promise<unknown>;
  config: FeishuConnectorConfig;
  onError: (error: unknown) => void;
  onMessage: (event: unknown) => Promise<void>;
  onReady: () => void;
  onReconnected: () => void;
  onReconnecting: () => void;
}) => FeishuWsClient | Promise<FeishuWsClient>;

type FeishuWsClient = {
  close(params?: { force?: boolean }): void;
  start(): Promise<void>;
  status?(): { reconnectAttempts?: number; state?: string };
};

type FeishuReceiverManagerOptions = {
  agentBridge?: ReturnType<typeof createFeishuAgentBridge>;
  bus?: EventBus;
  database: RunnerDatabase;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
  retryBaseMs?: number;
  wsFactory?: FeishuWsFactory;
};

const DISABLED_STATUS: FeishuReceiverStatus = {
  connected: false,
  last_error: "",
  last_event_at: "",
  receive_mode: "websocket",
  reconnect_attempts: 0,
  state: "disabled"
};

export function createFeishuReceiverManager(options: FeishuReceiverManagerOptions) {
  let client: FeishuWsClient | null = null;
  let generation = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let status: FeishuReceiverStatus = { ...DISABLED_STATUS };

  async function restart(config: FeishuConnectorConfig): Promise<void> {
    stop();
    status = { ...DISABLED_STATUS, receive_mode: config.receiveMode };
    if (!shouldStart(config)) return;
    status = { ...status, state: "connecting" };
    await startClient(config, generation);
  }

  function stop(): void {
    generation += 1;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = undefined;
    client?.close({ force: true });
    client = null;
    status = { ...status, connected: false, state: "disabled" };
  }

  async function startClient(config: FeishuConnectorConfig, expectedGeneration: number): Promise<void> {
    const factory = options.wsFactory ?? defaultFeishuWsFactory;
    try {
      const next = await factory({
        config,
        onCardAction: (event) => expectedGeneration === generation
          ? ingestCardAction(event, config)
          : Promise.resolve({ ok: false, reason: "stale_receiver_generation" }),
        onError: (error) => { if (expectedGeneration === generation) fail(error); },
        onMessage: (event) => expectedGeneration === generation ? ingest(event, config) : Promise.resolve(),
        onReady: () => { if (expectedGeneration === generation) connect(); },
        onReconnected: () => { if (expectedGeneration === generation) connect(); },
        onReconnecting: () => { if (expectedGeneration === generation) reconnect(); }
      });
      if (expectedGeneration !== generation) {
        next.close({ force: true });
        return;
      }
      client = next;
      void next.start().catch((error) => scheduleReconnect(error, config, expectedGeneration));
    } catch (error) {
      scheduleReconnect(error, config, expectedGeneration);
    }
  }

  function scheduleReconnect(error: unknown, config: FeishuConnectorConfig, expectedGeneration: number): void {
    if (expectedGeneration !== generation || retryTimer) return;
    client?.close({ force: true });
    client = null;
    fail(error);
    const attempt = status.reconnect_attempts + 1;
    status = { ...status, reconnect_attempts: attempt };
    const delay = Math.min(Math.max(options.retryBaseMs ?? 5_000, 0) * (2 ** Math.min(attempt - 1, 4)), 60_000);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (expectedGeneration !== generation) return;
      status = { ...status, state: "reconnecting" };
      void startClient(config, expectedGeneration);
    }, delay);
  }

  function currentStatus(): FeishuReceiverStatus {
    const live = client?.status?.();
    return {
      ...status,
      reconnect_attempts: live?.reconnectAttempts ?? status.reconnect_attempts,
      state: normalizeState(live?.state, status.state)
    };
  }

  async function ingest(event: unknown, config: FeishuConnectorConfig): Promise<void> {
    status = { ...status, last_event_at: new Date().toISOString() };
    const rawRef = rawPayloadRef(event);
    try {
      const normalized = normalizeFeishuMessageEvent(event, { rawEventRef: rawRef });
      const result = ingestFeishuMessageEvent(event, receiverContext(config), {
        rawPayloadRef: rawRef,
        transport: "websocket"
      });
      // Acknowledge the websocket event once it is durably ingested; the
      // Supervisor turn runs in its conversation lane.
      void options.agentBridge?.handle({ event: normalized, ingest: result }).catch(fail);
    } catch (error) {
      fail(error);
      publishFeishuAudit(receiverContext(config), {
        connector: "feishu",
        outcome: "rejected",
        raw_payload_ref: rawRef,
        reason: "websocket_event_rejected",
        transport: "websocket"
      });
    }
  }

  async function ingestCardAction(event: unknown, config: FeishuConnectorConfig): Promise<unknown> {
    status = { ...status, last_event_at: new Date().toISOString() };
    const rawRef = rawPayloadRef(event);
    const interaction = normalizeFeishuImInteraction(event);
    if (interaction) {
      const result = await resolveFeishuImInteraction(receiverContext(config), interaction);
      if (result.reason !== "consumed" && result.reason !== "already_consumed") {
        return publishRejectedCardAction(config, rawRef, `im_interaction_${result.reason}`);
      }
      return result;
    }
    const approvalAction = normalizeFeishuApprovalAction(event);
    if (approvalAction) {
      if (!cardActionAllowed(config, approvalAction)) return publishRejectedCardAction(config, rawRef, "approval_callback_forbidden");
      return acceptedInteractionResult(
        await resolveLegacyFeishuApprovalInteraction(receiverContext(config), approvalAction),
        config,
        rawRef
      );
    }
    const piAction = normalizeFeishuPiActionCardAction(event);
    if (piAction) {
      if (!cardActionAllowed(config, piAction)) return publishRejectedCardAction(config, rawRef, "pi_action_callback_forbidden");
      return acceptedInteractionResult(
        await resolveLegacyFeishuPiActionInteraction(receiverContext(config), piAction),
        config,
        rawRef
      );
    }
    const projectAction = normalizeFeishuProjectSelectionAction(event);
    if (!projectAction) return publishRejectedCardAction(config, rawRef, "unsupported_card_action");
    const result = await resolveLegacyFeishuProjectSelectionInteraction(receiverContext(config), projectAction);
    const accepted = acceptedInteractionResult(result, config, rawRef);
    return result.reason === "consumed" || result.reason === "already_consumed"
      ? projectSelectionCallbackAcceptedBody()
      : accepted;
  }

  function receiverContext(config: FeishuConnectorConfig) {
    return { agentBridge: options.agentBridge, bus: options.bus, config, database: options.database, providers: options.providers };
  }

  function connect(): void {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = undefined;
    status = { ...status, connected: true, last_error: "", state: "connected" };
  }

  function reconnect(): void {
    status = {
      ...status,
      connected: false,
      reconnect_attempts: status.reconnect_attempts + 1,
      state: "reconnecting"
    };
  }

  function fail(error: unknown): void {
    status = {
      ...status,
      connected: false,
      last_error: safeError(error),
      state: "failed"
    };
  }

  return { restart, status: currentStatus, stop };
}

const defaultFeishuWsFactory: FeishuWsFactory = async (input) => {
  const Lark = await import("@larksuiteoapi/node-sdk");
  const dispatcher = new Lark.EventDispatcher({}).register({
    "card.action.trigger": async (data: unknown) => input.onCardAction(data),
    "im.message.receive_v1": async (data: unknown) => input.onMessage(data)
  });
  const wsClient = new Lark.WSClient({
    appId: input.config.appId,
    appSecret: input.config.appSecret,
    autoReconnect: true,
    loggerLevel: Lark.LoggerLevel.info,
    onError: (error: Error) => input.onError(error),
    onReady: input.onReady,
    onReconnected: input.onReconnected,
    onReconnecting: input.onReconnecting,
    source: "xuanwu"
  });
  return {
    close: (params) => wsClient.close(params),
    start: () => wsClient.start({ eventDispatcher: dispatcher }),
    status: () => {
      const current = wsClient.getConnectionStatus();
      return { reconnectAttempts: current.reconnectAttempts, state: current.state };
    }
  };
};

function shouldStart(config: FeishuConnectorConfig): boolean {
  return config.receiveMode === "websocket" && feishuConnectorStatus(config).enabled === true;
}

function publishRejectedCardAction(config: FeishuConnectorConfig, rawRef: string, reason: string): void {
  publishFeishuAudit({ config }, {
    connector: "feishu",
    outcome: "rejected",
    raw_payload_ref: rawRef,
    reason,
    transport: "websocket"
  });
}

function acceptedInteractionResult(
  result: ImInteractionHandleResult,
  config: FeishuConnectorConfig,
  rawRef: string
): unknown {
  if (result.reason === "consumed" || result.reason === "already_consumed") {
    return result.resolution ?? result;
  }
  publishRejectedCardAction(config, rawRef, `im_interaction_${result.reason}`);
  return result;
}

function cardActionAllowed(
  config: FeishuConnectorConfig,
  action: { chatID?: string; userID?: string; userOpenID?: string }
): boolean {
  if (!targetAllowed(config.allowedChatIds, cleanString(action.chatID))) return false;
  if (!targetAllowed(config.allowedUserIds, cleanString(action.userID)) &&
    !targetAllowed(config.allowedUserIds, cleanString(action.userOpenID))) return false;
  return true;
}

function targetAllowed(allowlist: string[], value: string): boolean {
  return allowlist.length === 0 || (value !== "" && allowlist.includes(value));
}

function normalizeState(
  state: string | undefined,
  fallback: FeishuReceiverStatus["state"]
): FeishuReceiverStatus["state"] {
  if (state === "connected") return "connected";
  if (state === "connecting") return "connecting";
  if (state === "reconnecting") return "reconnecting";
  if (state === "failed") return "failed";
  return fallback;
}

function safeError(error: unknown): string {
  return redactSensitiveText(error instanceof Error ? error.message : String(error));
}
