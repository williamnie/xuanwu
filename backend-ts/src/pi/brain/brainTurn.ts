/**
 * v0.4.0 M2.8 + ADR-XW-0104：玄武只有一个大脑（大纲 §3：投递、核验、草稿、通用事务都由同一个主 Pi 做，共享同一套 Soul、
 * 上下文和 Matter 视图，不再为每个环节新建隔离的 prompt profile）。
 *
 * 主人说话时是「对话回合」（http/pi/piConversationApi.ts）；事项有变化、到点写简报时是「后台回合」，就是这里。
 * 两种回合用同一套 chat 配置：同一份系统提示词（Soul、记忆、派活与管事规则、技能）、同一套工具、同一份现状摘要。
 * 区别只有两处：
 * - 输入：后台回合没有主人的话，输入是程序组装的事实（事项视图、动作结果、简报事实清单）。
 * - 授权：后台回合是玄武自己发起的，所有动作都按 manual 走审批（出卡片等主人点），只读照常执行；
 *   Matter 工具只改玄武自己的事项和草稿，不经动作关卡（M1 D3）。
 *
 * 会话：给了 session 就接着那段会话往下说（一件事一段，pi/matters/matterSession.ts）；没给就是一次性的（写简报）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { existsSync } from "node:fs";
import { getPiSupervisor } from "../../db/repositories/pi.ts";
import { cleanString } from "../../util/values.ts";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { memoryDigestPrompt } from "../memory/memoryDigest.ts";
import { neutralize } from "../inbox/triageContext.ts";
import { structuredAssistantProviderError } from "../runtime/structuredAssistantOutput.ts";
import type { PiGatePolicy } from "../actions/actionGate.ts";
import { worldDigestEnabled } from "./brainSettings.ts";
import { buildWorldDigest } from "./worldDigest.ts";
import { ownerIdentityLine } from "./ownerIdentity.ts";
import { BRAIN_BACKGROUND_SOURCE } from "../runtime/costRouting.ts";

export { BRAIN_BACKGROUND_SOURCE };

export const BRAIN_TURN_TIMEOUT_MS = 300_000;
const ONE_OFF_CONVERSATION_PREFIX = "xuanwu-main-";
const MEMORY_QUERY_MAX = 2000;

export type BrainTurnSession = {
  conversationId: string;
  /** 上次留下的会话文件；空或已不在时开一段新的。 */
  file: string;
  /** 会话打开后告诉调用方文件在哪，下次好接着说。 */
  onOpen: (file: string) => void;
};
export type BrainTurnInput = {
  /** 这一回合的输入（程序组装的事实），作为用户消息发给大脑。 */
  prompt: string;
  /** 这个回合为什么跑，进一次性会话的 id 方便排查。 */
  purpose: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onIssueEnqueued?: (projectId: string) => void;
  /** 除对话常驻工具外，这一回合必须直接可用的工具；拿不到就报错，不带着残缺的工具往下跑。 */
  requiredTools?: readonly string[];
  session?: BrainTurnSession;
  /** 每个工具跑完告诉调用方一声（事项会话据此知道哪些东西没打开）。 */
  onToolEnd?: (finished: BrainFinishedTool) => void;
};
export type BrainFinishedTool = { name: string; args: unknown; details: unknown; text: string; isError: boolean };
export type BrainTurnResult = { text: string };
/** 跑一次后台回合。可在测试里替换。 */
export type BrainTurn = (db: RunnerDatabase, input: BrainTurnInput) => Promise<BrainTurnResult>;

export const runBrainBackgroundTurn: BrainTurn = async (db, input) => {
  const agent = getPiSupervisor(db);
  if (!agent || agent.enabled !== 1) throw new Error("supervisor unavailable");
  const { createPiRuntimeSession, PI_RUNNER_CHAT_ACTIONS } = await import("../../http/pi/piRuntime.ts");
  const { conversationAuthorization } = await import("../../http/pi/piConversationAuthorization.ts");
  const runtime = await createPiRuntimeSession(db, {
    agent,
    authorization: backgroundAuthorization(conversationAuthorization(false, undefined, PI_RUNNER_CHAT_ACTIONS)),
    channelContext: brainSharedContext(db),
    chatToolMode: "full",
    conversationID: input.session?.conversationId ?? `${ONE_OFF_CONVERSATION_PREFIX}${cleanString(input.purpose) || "turn"}-${crypto.randomUUID()}`,
    memoryQuery: neutralize(input.prompt).slice(0, MEMORY_QUERY_MAX),
    onIssueEnqueued: input.onIssueEnqueued,
    promptProfile: "chat",
    requiredTools: input.requiredTools,
    retry: { enabled: false, maxRetries: 0, provider: { maxRetries: 0 } },
    sessionFile: input.session?.file && existsSync(input.session.file) ? input.session.file : undefined,
    source: BRAIN_BACKGROUND_SOURCE
  });
  const stopWatching = input.onToolEnd ? runtime.session.subscribe(finishedTools(input.onToolEnd)) : undefined;
  try {
    if (runtime.session.sessionFile) input.session?.onOpen(runtime.session.sessionFile);
    await promptWithTimeout(runtime.session, input.prompt, input.timeoutMs ?? BRAIN_TURN_TIMEOUT_MS, input.signal);
    const providerError = structuredAssistantProviderError(runtime.session);
    if (providerError !== "") throw new Error(`brain turn provider failed: ${providerError}`);
    // 只取公开正文，不用 thinking 兜底（推理过程不能当成说给主人的话）。
    return { text: cleanString(runtime.session.getLastAssistantText()) };
  } finally {
    stopWatching?.();
    runtime.dispose();
  }
};

/** 把会话里工具开始、结束两个事件拼成一条：开始时有参数，结束时有结果。 */
function finishedTools(onToolEnd: (finished: BrainFinishedTool) => void): (event: AgentSessionEvent) => void {
  const started = new Map<string, unknown>();
  return (event) => {
    if (event.type === "tool_execution_start") started.set(event.toolCallId, event.args);
    if (event.type !== "tool_execution_end") return;
    const result = event.result as { content?: Array<{ type: string; text?: string }>; details?: unknown } | undefined;
    const args = started.get(event.toolCallId);
    started.delete(event.toolCallId);
    try {
      onToolEnd({
        name: event.toolName, args, details: result?.details, isError: event.isError,
        text: (result?.content ?? []).map((block) => block.type === "text" ? block.text ?? "" : "").join("\n")
      });
    } catch (error) {
      console.warn("[brain] watching tool results failed:", error instanceof Error ? error.message : error);
    }
  };
}

/** 对话回合和后台回合共用的现状：主人是谁 + 现状摘要 + 记忆摘要（对话回合见 piConversationApi.runPiConversationPrompt）。 */
export function brainSharedContext(db: RunnerDatabase, now = new Date()): string {
  return [ownerIdentityLine(db), worldDigestEnabled(db) ? buildWorldDigest(db, now) : "", memoryDigestPrompt(db, now)].filter(Boolean).join("\n");
}

/** 同一份授权范围，但玄武自己发起：一律 manual，动作出卡片等主人点，只读照常。 */
export function backgroundAuthorization(chat: PiGatePolicy): PiGatePolicy {
  return { ...chat, mode: "manual", askOnMissingAuthorization: false };
}

async function promptWithTimeout(
  session: { abort(): Promise<void>; prompt(text: string, options: { expandPromptTemplates: boolean; source: "rpc" }): Promise<void> },
  text: string, timeoutMs: number, signal?: AbortSignal
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  signal?.throwIfAborted();
  const onAbort = () => { void session.abort().catch(() => undefined); };
  signal?.addEventListener("abort", onAbort, { once: true });
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`brain turn timed out after ${timeoutMs}ms`));
      void session.abort().catch(() => undefined);
    }, timeoutMs);
  });
  try {
    await Promise.race([session.prompt(text, { expandPromptTemplates: false, source: "rpc" }), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
