import { getProject } from "../../db/repositories/projects.ts";
/**
 * v0.4.0 M2.8：玄武只有一个大脑（大纲 §3：投递、核验、草稿、通用事务都由同一个主 Pi 做，共享同一套 Soul、上下文和
 * Matter 视图，不再为每个环节新建隔离的 prompt profile）。
 *
 * 主人说话时是「对话回合」（http/pi/piConversationApi.ts）；事项有变化、到点写简报、交代的事要在后台做时是「后台回合」，
 * 就是这里。两种回合用同一套 chat 配置：同一份系统提示词（Soul、记忆、派活与管事规则、技能）、同一套工具、同一份现状摘要。
 * 区别只有三处：
 * - 输入：后台回合没有主人的话，输入是程序组装的事实（事项视图、简报事实清单、交代的事）。
 * - 授权：后台回合是玄武自己发起的，所有动作都按 manual 走审批（出卡片等主人点），只读照常执行；
 *   Matter 工具只改玄武自己的事项和草稿，不经动作关卡（M1 D3）。
 * - 会话：每个回合开一个新会话（xuanwu-main-<uuid>），不靠上一回合的对话记录，状态都在数据库里（M1 D3）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiSupervisor } from "../../db/repositories/pi.ts";
import { cleanString } from "../../util/values.ts";
import { memoryDigestPrompt } from "../memory/memoryDigest.ts";
import { neutralize } from "../inbox/triageContext.ts";
import { structuredAssistantProviderError } from "../runtime/structuredAssistantOutput.ts";
import type { PiGatePolicy } from "../actions/actionGate.ts";
import { worldDigestEnabled } from "./brainSettings.ts";
import { buildWorldDigest } from "./worldDigest.ts";
import { BRAIN_BACKGROUND_SOURCE } from "../runtime/costRouting.ts";

export { BRAIN_BACKGROUND_SOURCE };

export const BRAIN_BACKGROUND_CONVERSATION_PREFIX = "xuanwu-main-";
export const BRAIN_TURN_TIMEOUT_MS = 300_000;
const MEMORY_QUERY_MAX = 2000;
const DIRECT_TASK_ACTIONS = ["issue.read", "issue.list", "issue.execution_status", "issue.status_summary", "project.list", "project.status",
  "repo.read_excerpt", "repo.search", "repo.tree", "session.read_summary"] as const;
const DIRECT_TASK_TOOLS = ["issue_read", "issue_list", "issue_execution_status", "issue_status_summary", "project_list", "project_status",
  "repo_read_excerpt", "repo_search", "repo_tree", "session_read_summary"];

export type BrainTurnInput = {
  /** 这一回合的输入（程序组装的事实），作为用户消息发给大脑。 */
  prompt: string;
  /** 这个回合为什么跑：matters / brief / take_on，进会话 id 方便排查。 */
  purpose: string;
  timeoutMs?: number;
  readOnly?: boolean;
  readOnlyProjectId?: string;
  signal?: AbortSignal;
  onIssueEnqueued?: (projectId: string) => void;
  /** 同一套已注册工具里，这一回合要常驻的额外工具（比如管事回合的 Matter 工具）；对话里它们经 capability_search 找到。 */
  preloadTools?: readonly string[];
};
export type BrainTurnResult = { text: string; toolEvidence?: string[] };
/** 跑一次后台回合。可在测试里替换。 */
export type BrainTurn = (db: RunnerDatabase, input: BrainTurnInput) => Promise<BrainTurnResult>;

export const runBrainBackgroundTurn: BrainTurn = async (db, input) => {
  const agent = getPiSupervisor(db);
  if (!agent || agent.enabled !== 1) throw new Error("supervisor unavailable");
  const { createPiRuntimeSession, PI_RUNNER_CHAT_ACTIONS } = await import("../../http/pi/piRuntime.ts");
  const { conversationAuthorization } = await import("../../http/pi/piConversationAuthorization.ts");
  const project = input.readOnly && input.readOnlyProjectId ? getProject(db, input.readOnlyProjectId) ?? undefined : undefined;
  const runtime = await createPiRuntimeSession(db, {
    agent,
    authorization: input.readOnly ? {
      mode: "manual", allowedActions: DIRECT_TASK_ACTIONS.filter(action => project || !action.startsWith("repo.")), allowedMcpCapabilities: [], askOnMissingAuthorization: false,
      scopes: [{ runner_resource: "issues" }, { runner_resource: "projects" }, { runner_resource: "own_sessions" }, ...(project ? [{ project_id: project.id }] : [])]
    } : backgroundAuthorization(conversationAuthorization(false, undefined, PI_RUNNER_CHAT_ACTIONS)),
    toolProject: project,
    channelContext: input.readOnly ? "" : brainSharedContext(db),
    chatToolMode: "full",
    conversationID: `${BRAIN_BACKGROUND_CONVERSATION_PREFIX}${cleanString(input.purpose) || "turn"}-${crypto.randomUUID()}`,
    memoryQuery: input.readOnly ? undefined : neutralize(input.prompt).slice(0, MEMORY_QUERY_MAX),
    onIssueEnqueued: input.onIssueEnqueued,
    promptProfile: "chat",
    retry: { enabled: false, maxRetries: 0, provider: { maxRetries: 0 } },
    source: BRAIN_BACKGROUND_SOURCE
  });
  try {
    if (input.readOnly) runtime.session.setActiveToolsByName(DIRECT_TASK_TOOLS.filter(tool => project || !tool.startsWith("repo_")));
    else if (input.preloadTools?.length) {
      runtime.session.setActiveToolsByName([...new Set([...runtime.session.getActiveToolNames(), ...input.preloadTools])]);
    }
    await promptWithTimeout(runtime.session, input.prompt, input.timeoutMs ?? BRAIN_TURN_TIMEOUT_MS, input.signal);
    const providerError = structuredAssistantProviderError(runtime.session);
    if (providerError !== "") throw new Error(`brain turn provider failed: ${providerError}`);
    // 只取公开正文，不用 thinking 兜底（推理过程不能当成说给主人的话）。
    return {
      text: cleanString(runtime.session.getLastAssistantText()),
      ...(input.readOnly ? { toolEvidence: runtime.session.state.messages.flatMap((message) =>
        message.role === "toolResult" && "content" in message && !message.isError
          ? [JSON.stringify(message.content).slice(0, 12000)] : []) } : {})
    };
  } finally {
    runtime.dispose();
  }
};

/** 对话回合和后台回合共用的现状：现状摘要 + 记忆摘要（对话回合见 piConversationApi.runPiConversationPrompt）。 */
export function brainSharedContext(db: RunnerDatabase, now = new Date()): string {
  return [worldDigestEnabled(db) ? buildWorldDigest(db, now) : "", memoryDigestPrompt(db, now)].filter(Boolean).join("\n");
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
