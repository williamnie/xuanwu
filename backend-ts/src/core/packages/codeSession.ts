import { readCodexRolloutTerminalStatus } from "../../providers/codex/rolloutTerminalStatus.ts";
import type { ExecutorProvider, SessionRef } from "../../providers/types.ts";
import type { Check } from "./codeWatch.ts";

type Item = Record<string, unknown>;
type Turn = { id: string; status?: string; error?: { message?: string }; items?: Item[] };
export function waitingStatus(status: unknown): boolean {
  if (typeof status === "object" && status) {
    const { type, activeFlags } = status as Item;
    return waitingStatus(type) || (Array.isArray(activeFlags) && activeFlags.some(waitingStatus));
  }
  return /^(blocked|waiting(For)?[_ -]?(approval|quota|user|input|userInput)|quota[_ -]?wait|pending[_ -]?approval)$/i.test(String(status));
}

function pending(items: Item[], qoder: boolean) {
  const answered = new Set(items.filter(one => one.type === "custom_tool_call_output").map(one => one.id));
  return items.some(one => {
    if (waitingStatus(one.status)) return true;
    // Qoder 的 Bash 调用本身就写 completed，另有一条同编号的输出才算命令结束。
    if (one.type === "commandExecution") return !answered.has(one.id) && (qoder || ["running", "inProgress", "pending"].includes(String(one.status)));
    if (one.type === "dynamicToolCall" && one.tool === "exec") return one.status === "inProgress";
    // Pi 的命令和提问在会话里是两条，用同一个调用编号配对。
    return one.type === "custom_tool_call" && /^(bash|shell|AskUserQuestion)$/i.test(String(one.name)) && !answered.has(one.id);
  });
}

/** 只查当前轮。Codex 的本地记录能比 RPC 先看到终态，RPC 还能带回最后一句和报错。 */
export async function inspectSession(provider: ExecutorProvider, session?: SessionRef, rollout = true, finalOnly = false): Promise<Check> {
  if (!session) return { status: "waiting" };
  const { sessionId, turnId } = session, codex = provider.id === "codex";
  const terminal = codex && rollout && turnId ? readCodexRolloutTerminalStatus(sessionId, { turnId }) : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let detail: Record<string, unknown> | undefined;
  try {
    detail = await Promise.race([
      provider.readSession?.(sessionId, { includeTurns: true }),
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 8000); }),
    ]);
  } catch { /* 没查到会话时，仍可用本地记录 */ }
  finally { clearTimeout(timer); }
  // 查询失败或超时，不能排除还有命令在跑。Codex 本地已有明确终态的仍可收尾。
  if (!detail && provider.readSession && !terminal) return { status: "waiting" };
  const turns = (Array.isArray(detail?.turns) ? detail.turns : []) as Turn[];
  // Claude 等家的历史轮次编号来自消息，和启动时给的编号不一定一样。
  const turn = turns.find(one => one.id === turnId) ?? (codex || turns.at(-1)?.status ? undefined : turns.at(-1));
  const items = turn?.items ?? [];
  const last = items.filter(one => one.type === "agentMessage" && (!finalOnly || one.phase !== "commentary")).at(-1)?.text;
  const said = typeof last === "string" ? last.trim() : "";
  const status = turn?.status ?? (!codex ? detail?.status : undefined);
  if (terminal === "interrupted" || ["failed", "interrupted", "cancelled", "canceled", "error"].includes(String(status))) {
    return { status: "failed", problem: turn?.error?.message || String(detail?.error || "这一轮中断了") };
  }
  if (terminal === "completed" || status === "completed" || status === "succeeded") return { status: "completed", said };
  if (waitingStatus(detail?.status) || waitingStatus(status) || detail?.running_command || pending(items, provider.id === "qoder" && detail?.isRunning === true)) return { status: "waiting" };
  if (!codex && detail?.isRunning !== true && (status === "idle" || (!status && detail?.isRunning === false)) && items.at(-1)?.type === "agentMessage" && said) return { status: "completed", said };
  return { status: "quiet" };
}
