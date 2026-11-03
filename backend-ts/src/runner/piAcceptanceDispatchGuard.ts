import { listIssueRuns, type IssueRun } from "../db/repositories/issues.ts";
import type { CompletionCard } from "../domain/acceptance/completionCard.ts";
import type { PiAcceptanceDecision } from "../pi/issues/issueAcceptance.ts";
import type { PiAcceptanceApplicationRuntime } from "./piAcceptanceApplication.model.ts";
import { requestUser } from "./piAcceptanceApplication.outcomes.ts";

// 只匹配 Host/Provider 适配层自己写入 issue_runs.error 的启动失败文案，不看模型输出。
// herdr 启动失败均带「未发送任务」；节点离线来自 NodeOfflineError。
const NODE_OFFLINE = /\bnode \S+ is offline\b/;
const NOT_DISPATCHED = [/未发送任务/, /^Claude startup cancelled$/, NODE_OFFLINE];

function dispatchFailure(run: IssueRun | undefined): string | null {
  if (!run || run.status !== "failed") return null;
  const error = run.error.trim();
  return NOT_DISPATCHED.some((pattern) => pattern.test(error)) ? error : null;
}

/**
 * 任务因执行环境未就绪（herdr 启动失败、节点离线）根本没有发出去时，立即再开 Run 只会在几秒内
 * 以同样原因失败（#1018、#996）。节点离线直接转人工；其它启动失败允许 PI 自动再派发一次，
 * 连续两个 Run 都没发出去就转人工，等环境修好后由人决定继续。
 */
export function pauseUndispatchedContinuation(
  runtime: PiAcceptanceApplicationRuntime, card: CompletionCard, decision: PiAcceptanceDecision
) {
  if (decision.decision !== "continue_same_session" && decision.decision !== "retry") return null;
  const runs = listIssueRuns(runtime.database, card.issue.id);
  const index = runs.findIndex((run) => run.id === card.run.id);
  const failure = dispatchFailure(runs[index]);
  if (!failure) return null;
  const repeated = index > 0 && dispatchFailure(runs[index - 1]) !== null;
  if (!NODE_OFFLINE.test(failure) && !repeated) return null;
  return requestUser(runtime, card, {
    ...decision,
    decision: "needs_user",
    human_review_kind: "decision",
    rationale: `执行环境未就绪，任务没有发送给执行者${repeated ? "，且连续两个 Run 都是同样情况" : ""}；Runner 已暂停自动${decision.decision === "retry" ? "重试" : "续跑"}，避免继续产生秒级失败的 Run。${failure}`,
    unmet_requirements: [
      ...decision.unmet_requirements,
      "需要先恢复执行环境（节点在线、herdr 终端登录与 hooks 就绪），再决定继续。"
    ]
  });
}
