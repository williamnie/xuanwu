import { deferLimitedAcceptance } from "./piAcceptanceProviderWait.ts";
import { safelyRequestMemoryReflection } from "../pi/memory/memoryReflectionQueue.ts";
import { resumeCompletionReply } from "../pi/issues/completionReply.ts";
import { listIssueEvents, recordIssueEvent } from "../db/repositories/issueEvents.ts";
import { getIssue, type Issue } from "../db/repositories/issues.ts";
import { assertCompletionCardIntegrity, type CompletionCard } from "../domain/acceptance/completionCard.ts";
import type { PiAcceptanceDecision } from "../pi/issues/issueAcceptance.ts";
import { githubWorkAcceptanceProblem } from "../integrations/github/issueWorkflow.ts";
import { assertPriorEvidenceReferences, assertPriorExecutionEvidenceFresh } from "../domain/acceptance/priorExecutionEvidence.ts";
import { MAX_AUTOMATIC_SAME_SESSION_CONTINUATIONS, MAX_CONSECUTIVE_NO_PROGRESS_CONTINUATIONS } from "./piAcceptanceApplication.model.ts";
import { pauseUndispatchedContinuation } from "./piAcceptanceDispatchGuard.ts";
import type { PiAcceptanceApplicationRuntime } from "./piAcceptanceApplication.model.ts";
import { applied, assertCurrentCard, recordDecision } from "./piAcceptanceApplication.audit.ts";
import { honorAcceptedDeliveryReview, recordContinuationProgress } from "./piAcceptanceApplication.progress.ts";
import { acceptIssue, requestUser, failIssue } from "./piAcceptanceApplication.outcomes.ts";
import { retryInNewSession } from "./piAcceptanceApplication.retry.ts";
import { continueSameSession } from "./piAcceptanceApplication.continuation.ts";

export async function applyPiAcceptanceDecision(
  runtime: PiAcceptanceApplicationRuntime,
  card: CompletionCard,
  decision: PiAcceptanceDecision
): Promise<Issue> {
  assertCompletionCardIntegrity(card);
  const replay = getIssue(runtime.database, card.issue.id);
  if (replay?.status === "done" && applied(runtime.database, card.issue.id, card.fingerprint)) {
    await resumeCompletionReply(runtime.database, replay, card.fingerprint, card.final_message);
    safelyRequestMemoryReflection(runtime.database, card.issue.id);
    return replay;
  }
  assertCurrentCard(runtime.database, card);
  assertPriorEvidenceReferences(card, decision);
  let effectiveDecision = honorAcceptedDeliveryReview(runtime.database, card, decision);
  if (effectiveDecision.decision === "accept") await assertPriorExecutionEvidenceFresh(runtime.database, card);
  if (effectiveDecision.decision === "accept" && !(card.human_review?.action === "accept" && card.human_review.request.kind === "acceptance")) {
    const problem = githubWorkAcceptanceProblem(runtime.database, card);
    if (problem) {
      const answers = listIssueEvents(runtime.database, card.issue.id, { types: ["issue.human_review_answered.v1"], limit: 20 });
      const latestApproval = [...answers].reverse().find(event => JSON.parse(event.payload).action === "accept");
      // 新的有效人工回答允许再做有界续跑；同一回答不能在后续每个 Run 重置预算。
      const priorFailures = listIssueEvents(runtime.database, card.issue.id, {
        types: ["github.acceptance_contract_failed.v1"], limit: 20, afterID: latestApproval?.id ?? 0
      });
      const runIDs = new Set(priorFailures.map(event => JSON.parse(event.payload).run_id));
      if (!runIDs.has(card.run.id)) recordIssueEvent(runtime.database, card.issue.id, "github.acceptance_contract_failed.v1", { run_id: card.run.id, problem });
      effectiveDecision = { ...effectiveDecision,
        decision: runIDs.size >= 2 ? "needs_user" : "continue_same_session", human_review_kind: "decision",
        rationale: runIDs.size >= 2 ? `交付报告与运行事实连续无法关联，已停止重复执行；需要检查报告或集成观测数据。${problem}` : problem,
        follow_up_prompt: `${problem} 仅 prior_evidence 中 reusable 且输入/环境覆盖范围已确认的原始命令可复用；若只是报告字段缺失，不重复执行这些命令。revalidation_required 按 reasons 选择必要补验；revalidation_commands 是来源索引，不得自动重放修改或外部副作用。`, unmet_requirements: [problem] };
    }
  }
  if (effectiveDecision.decision === "accept") return acceptIssue(runtime, card, effectiveDecision);
  recordDecision(runtime.database, card, effectiveDecision);
  if (effectiveDecision.decision === "needs_user") return requestUser(runtime, card, effectiveDecision);
  if (effectiveDecision.decision === "failed") return failIssue(runtime, card, effectiveDecision);
  const waiting = deferLimitedAcceptance(runtime, card, effectiveDecision);
  if (waiting) return waiting;
  const undispatched = pauseUndispatchedContinuation(runtime, card, effectiveDecision);
  if (undispatched) return undispatched;
  if (effectiveDecision.decision === "retry") return retryInNewSession(runtime, card, effectiveDecision);
  const continuation = recordContinuationProgress(runtime.database, card, effectiveDecision);
  if (continuation.noProgressStreak >= MAX_CONSECUTIVE_NO_PROGRESS_CONTINUATIONS) {
    return requestUser(runtime, card, {
      ...effectiveDecision,
      decision: "needs_user",
      // 执行者已报完成、只是 PI 无法核验时，交给人判断是否接受当前交付；否则只能“确认决策/要求修改”，人工核验后无法收口。
      human_review_kind: card.provider_outcome.outcome === "completed" ? "acceptance" : "decision",
      rationale: `连续 ${continuation.noProgressStreak} 个 Run 没有实质进展，Runner 已暂停自动 continue，避免原地循环和持续消耗资源。${effectiveDecision.rationale}`,
      user_question: `「${card.issue.title}」连续 ${continuation.noProgressStreak} 轮返工都没有实质进展，我先停了，免得原地打转。卡住的地方：${stuckPoint(effectiveDecision)} 你想让它换个思路继续，还是先放一放？`,
      unmet_requirements: [
        ...effectiveDecision.unmet_requirements,
        "需要人工检查当前 Provider Session，并决定继续、调整提示词、切换模型或终止。"
      ]
    });
  }
  if (continuation.continuationCount > MAX_AUTOMATIC_SAME_SESSION_CONTINUATIONS) {
    return requestUser(runtime, card, {
      ...effectiveDecision,
      decision: "needs_user",
      human_review_kind: card.provider_outcome.outcome === "completed" ? "acceptance" : "decision",
      rationale: `自上次人工介入以来已自动续跑 ${continuation.continuationCount - 1} 次仍未验收，Runner 已暂停自动 continue，避免同一缺口反复续跑。${effectiveDecision.rationale}`,
      user_question: `「${card.issue.title}」已经自动返工 ${continuation.continuationCount - 1} 次还没通过验收，我先停了。还差：${stuckPoint(effectiveDecision)} ${card.provider_outcome.outcome === "completed" ? "你看过觉得可以就接受，或者告诉我还要改什么。" : "要继续改，还是调整要求？"}`,
      unmet_requirements: [
        ...effectiveDecision.unmet_requirements,
        "需要人工判断是否接受当前交付、补充验收证据，或调整要求后继续。"
      ]
    });
  }
  return continueSameSession(runtime, card, effectiveDecision);
}

/** Host 代为转人工时，给用户看的“卡在哪”：取第一条未满足项，没有则取验收理由，限长并补句号。 */
function stuckPoint(decision: PiAcceptanceDecision): string {
  const text = (decision.unmet_requirements[0] ?? decision.rationale).trim().slice(0, 300);
  return /[。！？.!?]$/.test(text) ? text : `${text}。`;
}
