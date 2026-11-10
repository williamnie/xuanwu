import type { RunnerDatabase } from "../db/database.ts";
import { listIssueEvents, recordIssueEvent } from "../db/repositories/issueEvents.ts";
import { getIssue, listIssueRuns } from "../db/repositories/issues.ts";
import type { CompletionCard } from "../domain/acceptance/completionCard.ts";
import type { PiAcceptanceDecision } from "../pi/issues/issueAcceptance.ts";
import { parseIssueEventProviderError } from "../pi/supervisor/providerErrorParser.ts";
import type { PiAcceptanceApplicationRuntime } from "./piAcceptanceApplication.model.ts";
import { requestUser } from "./piAcceptanceApplication.outcomes.ts";

const WAIT_EVENT = "issue.pi_acceptance_provider_wait.v1";

// 绑定终态 Run，避免旧限额或用户反馈污染后续执行。等待不创建 Run、不增加无进展计数。
export function acceptanceProviderWait(db: RunnerDatabase, issueID: number): string | null {
  const run = listIssueRuns(db, issueID).at(-1);
  const events = listIssueEvents(db, issueID, { types: [WAIT_EVENT], limit: 20 });
  for (const event of [...events].reverse()) {
    const payload = JSON.parse(event.payload);
    if (payload.run_id === run?.id) return payload.retry_at;
  }
  return null;
}

export function deferLimitedAcceptance(
  runtime: PiAcceptanceApplicationRuntime, card: CompletionCard, decision: PiAcceptanceDecision,
  now = new Date()
) {
  if (decision.decision !== "continue_same_session" && decision.decision !== "retry") return null;
  // 只检查 Host 记录的本 Run 终态，绝不扫描用户提示词或测试输出。
  const event = [...listIssueEvents(runtime.database, card.issue.id, {
    types: ["issue.pi_acceptance_requested.v1"], limit: 100
  })].reverse().find(row => {
    const payload = JSON.parse(row.payload);
    return payload.issue_run_id === card.run.id && typeof payload.provider_outcome === "string";
  });
  if (!event) return null;
  const terminal = JSON.parse(event.payload);
  if (terminal.provider_outcome !== "failed") return null;
  const signal = parseIssueEventProviderError({ type: "error", provider: card.run.provider,
    error: terminal.provider_reason }, { now: new Date(event.created_at) });
  if (signal.category !== "rate_limit" && signal.category !== "quota") return null;
  const retryAt = signal.retry_after_at;
  if (!retryAt) return requestUser(runtime, card, { ...decision, decision: "needs_user",
    human_review_kind: "decision", rationale: `供应商额度耗尽，未提供可靠恢复时间，已停止自动续跑。${terminal.provider_reason}`,
    user_question: `「${card.issue.title}」做到一半，执行账户的额度用完了，也查不到什么时候恢复，我先停了。额度恢复后跟我说一声继续，或者换一个可用的执行账户。`,
    follow_up_prompt: "请在额度恢复后继续，或选择可用的执行账户。" });
  if (Date.parse(retryAt) <= now.getTime()) return null;
  if (acceptanceProviderWait(runtime.database, card.issue.id) !== retryAt) {
    recordIssueEvent(runtime.database, card.issue.id, WAIT_EVENT, {
      run_id: card.run.id, card_fingerprint: card.fingerprint, retry_at: retryAt,
      reason: terminal.provider_reason, attempted_decision: decision.decision
    });
  }
  return getIssue(runtime.database, card.issue.id)!;
}
