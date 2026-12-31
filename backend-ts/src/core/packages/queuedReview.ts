import type { ExternalSessionProvider } from "../../app/sessionContinuationExecutor.ts";
import { codexQueue, codexQueueSupported, CodexQueueError } from "../../providers/codex/codexQueue.ts";
import { prepareDesktopTurnMonitor } from "../../providers/codex/desktopContinuationMonitor.ts";
import { CodexThreadLifecycleError } from "../../providers/codex/threadLifecycle.ts";

/** 只认恢复前的写锁冲突。turn/start 失败时可能已送达，不能重发。 */
export function heldReview(error: unknown, thread: string) {
  return error instanceof CodexThreadLifecycleError && error.detail.method === "thread/resume"
    && error.detail.message === `codex rpc -32600: thread ${thread} already has an active writer`;
}

/** 由原客户端自己消费消息。只认发送前光标之后、原仓库、原评审会话中实际只读的那轮。 */
export async function queueReview(provider: ExternalSessionProvider, thread: string, cwd: string, prompt: string,
  signal: AbortSignal, before: (() => void | Promise<void>) | undefined, claimed: (turn: string) => void) {
  const { codexCli: cli, codexCredentialHome: home } = provider;
  if (!provider.readSession || !cli || !await codexQueueSupported(cli))
    throw new Error("原评审正由客户端打开，这台电脑的 Codex 不能向原会话排队");
  const detail = await provider.readSession(thread, { includeTurns: false });
  if (detail.provider_session_id !== thread || detail.cwd !== cwd || detail.ephemeral || detail.isRunning)
    throw new Error("原评审会话还在忙，或者工作目录和之前不同，未发送");
  const monitor = await prepareDesktopTurnMonitor({ session_id: thread, cwd }, { path: detail.path }, home, { readOnlyReview: true });
  if (signal.aborted) throw new Error("补验已取消，未发送");
  await before?.();
  if (signal.aborted) throw new Error("补验已取消，未发送");
  try { await codexQueue(cli, { sessionId: thread, text: prompt, codexHome: home }); }
  catch (error) {
    // CLI 超时或输出变更时可能已入队。继续查原会话，绝不再次投递。
    if (!(error instanceof CodexQueueError && error.possibleInput)) throw error;
  }
  const claim = new AbortController();
  const timer = setTimeout(() => claim.abort(), 2 * 60_000);
  try {
    const result = await monitor.waitForPrompt(prompt, {
      timeoutMs: 29 * 60_000, signal: AbortSignal.any([signal, claim.signal]),
      onTurn(id) { clearTimeout(timer); claimed(id); },
    });
    if (claim.signal.aborted) throw new Error("评审消息已排队，但没能确认原会话开启补验；请查看原会话，不要重复投递");
    if (result.status !== "completed") throw new Error(result.reason);
    if (signal.aborted || !result.turn_id || !result.text.trim()) throw new Error("没有核实原评审的最终意见");
    return result.text;
  } finally { clearTimeout(timer); }
}
