import { safelyRequestMemoryReflection } from "../pi/memory/memoryReflectionQueue.ts";
import { recordHandoffLedger } from "../pi/brain/brainLedgerHooks.ts";
import { draftCompletionReply } from "../pi/issues/completionReply.ts";
import { notifyCompletionResult } from "../pi/issues/completionResultNotice.ts";
import { recordIssueEvent } from "../db/repositories/issueEvents.ts";
import { type Issue } from "../db/repositories/issues.ts";
import { recordIssueCompletionCard, type CompletionCard } from "../domain/acceptance/completionCard.ts";
import { createHumanReviewRequest } from "../domain/review/humanReview.ts";
import type { PiAcceptanceDecision } from "../pi/issues/issueAcceptance.ts";
import { applyPiSemanticIssueStatus } from "./piIssueLifecycle.ts";
import { prepareAcceptedDelivery, ACCEPTED_DELIVERY_SOURCE } from "../domain/handoff/acceptedDelivery.ts";
import { recordEvidenceRecords } from "../db/repositories/evidence.ts";
import { recordHandoffDelivery } from "../notifications/handoffNotifier.ts";
import { assertPriorExecutionEvidenceFresh, assertPriorExecutionEvidenceLedgerFresh } from "../domain/acceptance/priorExecutionEvidence.ts";
import { PI_ACCEPTANCE_APPLIED_EVENT } from "./piAcceptanceApplication.model.ts";
import type { PiAcceptanceApplicationRuntime } from "./piAcceptanceApplication.model.ts";
import { applied, assertCurrentCard, recordDecision, publishStatus } from "./piAcceptanceApplication.audit.ts";
import { mustGetIssue } from "./piAcceptanceRequest.ts";

export async function acceptIssue(
  runtime: PiAcceptanceApplicationRuntime,
  card: CompletionCard,
  decision: PiAcceptanceDecision
): Promise<Issue> {
  const db = runtime.database;
  // Git 只读观察在事务外准备；事务内再次校验版本，原子保存终态与交付账本。
  const delivery = await prepareAcceptedDelivery(db, card, decision);
  await assertPriorExecutionEvidenceFresh(db, card);
  const result = db.transaction(() => {
    const current = mustGetIssue(db, card.issue.id);
    if (current.status === "done" && applied(db, current.id, card.fingerprint)) return { issue: current, notification: null };
    assertCurrentCard(db, card);
    assertPriorExecutionEvidenceLedgerFresh(db, card);
    recordDecision(db, card, decision);
    recordIssueCompletionCard(db, card, ACCEPTED_DELIVERY_SOURCE);
    recordEvidenceRecords(db, card.issue.id, delivery.evidence, { recorded_at: delivery.recorded_at, source: ACCEPTED_DELIVERY_SOURCE });
    const receipt = recordHandoffDelivery({ database: db, issue_id: card.issue.id, handoff: delivery.handoff,
      recorded_at: delivery.recorded_at, source: ACCEPTED_DELIVERY_SOURCE });
    const issue = applyPiSemanticIssueStatus(db, card.issue.id, {
      card_fingerprint: card.fingerprint, decision: decision.decision, reason: decision.rationale,
      run_id: card.run.id, status: "done"
    });
    recordIssueEvent(db, issue.id, PI_ACCEPTANCE_APPLIED_EVENT, {
      action: "accept", card_fingerprint: card.fingerprint, decision,
      from_status: current.status, run_id: card.run.id, status: "done"
    });
    return { issue, notification: receipt.notification, handoff: receipt.notification ? receipt.record.handoff : null };
  }).immediate();
  const write = result.issue;
  if ("handoff" in result && result.handoff) recordHandoffLedger(db, { issueId: write.id, projectId: write.project_id, handoff: result.handoff });
  safelyRequestMemoryReflection(db, write.id);
  if (result.notification) runtime.bus?.publish({ issueId: write.id, projectId: write.project_id,
    type: "handoff.notification", status: delivery.handoff.status, payload: result.notification.payload });
  publishStatus(runtime, write);
  // done 已提交，先推送状态和交付通知再起草：模型最长等 30 秒；起草失败仍抛出，由重复验收经 resume 补齐。
  const reply = await draftCompletionReply(db, write, delivery.handoff, { finalMessage: card.final_message });
  // 没有要回复的外部消息时，单独把结果告诉主人；有的话 completionReply 那一条已带结果。
  if (!reply && decision.result_summary) {
    try { notifyCompletionResult(db, write, decision.result_summary, card.fingerprint); }
    catch (error) { console.error(JSON.stringify({ event: "completion_result_notice_failed", issue_id: write.id, error: error instanceof Error ? error.message : String(error) })); }
  }
  return write;
}

export function requestUser(
  runtime: PiAcceptanceApplicationRuntime,
  card: CompletionCard,
  decision: PiAcceptanceDecision
): Issue {
  const issue = applyPiSemanticIssueStatus(runtime.database, card.issue.id, {
    card_fingerprint: card.fingerprint,
    decision: decision.decision,
    reason: decision.rationale,
    run_id: card.run.id,
    status: "needs_user"
  });
  createHumanReviewRequest(runtime.database, card.issue.id, {
    acceptance_summary: decision.evidence_refs,
    consequences: decision.unmet_requirements.join("；"),
    evidence_refs: [`completion-card:${card.fingerprint}`, ...decision.evidence_refs],
    // 缺少结构化类型时按普通决策处理，绝不能把补充信息或授权误当成接受当前交付。
    kind: decision.human_review_kind ?? "decision",
    // user_question 是写给人看的；模型没给时退回审计理由，保证问题不为空。
    question: decision.user_question || decision.rationale,
    recommendation: decision.follow_up_prompt ?? ""
  }, { bus: runtime.bus });
  recordIssueEvent(runtime.database, card.issue.id, PI_ACCEPTANCE_APPLIED_EVENT, {
    action: "needs_user",
    card_fingerprint: card.fingerprint,
    decision,
    run_id: card.run.id,
    status: "needs_user"
  });
  publishStatus(runtime, issue);
  return issue;
}

export function failIssue(
  runtime: PiAcceptanceApplicationRuntime,
  card: CompletionCard,
  decision: PiAcceptanceDecision
): Issue {
  const issue = runtime.database.transaction(() => {
    const failed = applyPiSemanticIssueStatus(runtime.database, card.issue.id, {
      card_fingerprint: card.fingerprint,
      decision: decision.decision,
      reason: decision.rationale,
      run_id: card.run.id,
      status: "failed"
    });
    recordIssueEvent(runtime.database, card.issue.id, PI_ACCEPTANCE_APPLIED_EVENT, {
      action: "failed",
      card_fingerprint: card.fingerprint,
      decision,
      run_id: card.run.id,
      status: "failed"
    });
    return failed;
  }).immediate();
  safelyRequestMemoryReflection(runtime.database, issue.id);
  publishStatus(runtime, issue);
  return issue;
}
