import { createDevDeploymentFollowup, recordDevDeploymentIssueSuccess } from "../pi/issues/devDeploymentFollowup.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../providers/types.ts";
import { recordIssueAccepted, recordIssueFailed, recordIssueNeedsOwner } from "../pi/matters/matterIssueEvents.ts";
import { heldFingerprint, PI_ACCEPTANCE_HELD_EVENT } from "../pi/matters/matterHeldAcceptance.ts";
import { syncMatterLinks } from "../pi/matters/matterLinking.ts";
import { appendMatterEvent, matterForEntity } from "../pi/matters/matterStore.ts";
import type { EventBus } from "../events/bus.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { mustGetIssue } from "./piAcceptanceRequest.ts";
import { cleanString, objectValue } from "../util/values.ts";
import type { PiAcceptanceDecision } from "../pi/issues/issueAcceptance.ts";
import { readIssueDecisionProjection, createHumanReviewRequest } from "../domain/review/humanReview.ts";
import { type CompletionCard, recordIssueCompletionCard, assertCompletionCardIntegrity } from "../domain/acceptance/completionCard.ts";
import { listIssueRuns, type Issue, getIssue } from "../db/repositories/issues.ts";
import { listIssueEvents, recordIssueEvent } from "../db/repositories/issueEvents.ts";
import { assertPriorExecutionEvidenceFresh, assertPriorExecutionEvidenceLedgerFresh, assertPriorEvidenceReferences } from "../domain/acceptance/priorExecutionEvidence.ts";
import { recordHandoffDelivery } from "../notifications/handoffNotifier.ts";
import { recordEvidenceRecords } from "../db/repositories/evidence.ts";
import { prepareAcceptedDelivery, ACCEPTED_DELIVERY_SOURCE } from "../domain/handoff/acceptedDelivery.ts";
import { applyPiSemanticIssueStatus } from "./piIssueLifecycle.ts";
import { completionReplyProposalId, draftCompletionReply, resumeCompletionReply } from "../pi/issues/completionReply.ts";
import { getActionProposal } from "../db/repositories/pi/actionProposals.ts";
import { recordHandoffLedger } from "../pi/brain/brainLedgerHooks.ts";
import { safelyRequestMemoryReflection } from "../pi/memory/memoryReflectionQueue.ts";
import { continueSameSession, retryInNewSession, honorAcceptedDeliveryReview, recordContinuationProgress } from "./piAcceptanceRetry.ts";
import { pauseUndispatchedContinuation } from "./piAcceptanceDispatchGuard.ts";
import { githubWorkAcceptanceProblem } from "../integrations/github/issueWorkflow.ts";
import { deferLimitedAcceptance } from "./piAcceptanceProviderWait.ts";
import { issueExecutionContextFull } from "../domain/work/issueExecutionAuthority.ts";
import { bt } from "../i18n/text.ts";

export const PI_ACCEPTANCE_DECISION_EVENT = "issue.pi_acceptance_decision.v1";

export const PI_ACCEPTANCE_APPLIED_EVENT = "issue.pi_acceptance_applied.v1";

export const PI_CONTINUATION_PROGRESS_EVENT = "issue.pi_continuation_progress.v1";

export const PI_HUMAN_ACCEPTANCE_HONORED_EVENT = "issue.pi_human_acceptance_honored.v1";

export const MAX_AUTOMATIC_FRESH_SESSION_RETRIES = 2;

export const MAX_CONSECUTIVE_NO_PROGRESS_CONTINUATIONS = 3;

// 两次人工介入之间最多自动续跑的次数，与 PI 自评的进展无关。
export const MAX_AUTOMATIC_SAME_SESSION_CONTINUATIONS = 3;

export type PiAcceptanceApplicationRuntime = {
  bus?: Pick<EventBus, "publish">;
  database: RunnerDatabase;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
};

export function assertCurrentCard(db: RunnerDatabase, card: CompletionCard): void {
  const issue = mustGetIssue(db, card.issue.id);
  if (issue.status !== "in_progress") {
    throw new Error(`PI acceptance requires in_progress; Issue is ${issue.status}`);
  }
  const run = listIssueRuns(db, issue.id).at(-1);
  if (!run || run.id !== card.run.id || run.ended_at === "") {
    throw new Error("PI acceptance completion card is stale for the latest canonical Run");
  }
  if (issue.updated_at !== card.issue.updated_at) {
    throw new Error("PI acceptance completion card is stale for the current Issue revision");
  }
  if (readIssueDecisionProjection(db, issue.id).owner !== "pi") {
    throw new Error("PI acceptance cannot bypass an open human review request");
  }
}

export function recordDecision(db: RunnerDatabase, card: CompletionCard, decision: PiAcceptanceDecision): void {
  const exists = listIssueEvents(db, card.issue.id, {
    limit: 50,
    types: [PI_ACCEPTANCE_DECISION_EVENT]
  }).some((event) => cleanString(objectValue(parseJson(event.payload)).card_fingerprint) === card.fingerprint);
  if (exists) return;
  recordIssueEvent(db, card.issue.id, PI_ACCEPTANCE_DECISION_EVENT, {
    card_fingerprint: card.fingerprint,
    decision,
    issue_updated_at: card.issue.updated_at,
    run_id: card.run.id
  });
}

export function applied(db: RunnerDatabase, issueID: number, fingerprint: string): boolean {
  return listIssueEvents(db, issueID, { limit: 50, types: [PI_ACCEPTANCE_APPLIED_EVENT] })
    .some((event) => cleanString(objectValue(parseJson(event.payload)).card_fingerprint) === fingerprint);
}

export function publishStatus(runtime: PiAcceptanceApplicationRuntime, issue: Issue): void {
  runtime.bus?.publish({
    issueId: issue.id,
    payload: JSON.stringify({ status: issue.status }),
    projectId: issue.project_id,
    type: "issue.status_changed"
  });
}

export function parseJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return {};
  }
}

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
  // v0.4.0 T5 / M2.8：验收只取证。结果交给这件事的大脑决定怎么告诉主人（推送 / 进简报 / 不说）、结不结案；
  // 每个 issue 都在某件事里，不再有单推「做完了」的老路径。先写事件再起草，新草稿不会被标过期。
  const matterId = recordMatterOutcome(db, write, () => recordIssueAccepted(db, write, { resultSummary: decision.result_summary ?? "", fingerprint: card.fingerprint }));
  let didDeploy = false;
  try {
    didDeploy = recordDevDeploymentIssueSuccess(db, write.id);
    if (!didDeploy && matterId !== null && delivery.handoff.changed_files.length && delivery.handoff.status !== "draft") {
      db.transaction(() => createDevDeploymentFollowup(db, write, matterId, delivery.handoff.id, card.git.final_revision)).immediate();
    }
  } catch {
    console.warn("[handoff] could not prepare DEV deployment follow-up");
  }
  if (didDeploy) return write;
  // done 已提交，先推送状态和交付通知再起草：模型最长等 30 秒；起草失败仍抛出，由重复验收经 resume 补齐。
  // 若 holdForBrain 阶段已提前起草并挂到 Matter，大脑汇报时已经见过这份草稿，这里直接复用、不再写 draft_created 二次唤醒大脑。
  const hadPreDraft = Boolean(getActionProposal(db, completionReplyProposalId(write.id)));
  const reply = await draftCompletionReply(db, write, delivery.handoff, { finalMessage: card.final_message });
  if (matterId !== null) linkNewDrafts(db, matterId, hadPreDraft ? "" : (reply?.id ?? ""));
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
    consequences: decision.unmet_requirements.join(bt("b.runner.piAcceptanceApplication.1")),
    evidence_refs: [`completion-card:${card.fingerprint}`, ...decision.evidence_refs],
    // 缺少结构化类型时按普通决策处理，绝不能把补充信息或授权误当成接受当前交付。
    kind: decision.human_review_kind ?? "decision",
    // user_question 是写给人看的；模型没给时退回审计理由，保证问题不为空。
    question: decision.user_question || decision.rationale,
    recommendation: decision.follow_up_prompt ?? ""
  }, { bus: runtime.bus });
  recordMatterOutcome(runtime.database, issue, () => recordIssueNeedsOwner(runtime.database, issue, { question: decision.user_question || decision.rationale, fingerprint: card.fingerprint }));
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
  recordMatterOutcome(runtime.database, issue, () => recordIssueFailed(runtime.database, issue, { reason: decision.rationale, fingerprint: card.fingerprint }));
  safelyRequestMemoryReflection(runtime.database, issue.id);
  publishStatus(runtime, issue);
  return issue;
}

export async function applyPiAcceptanceDecision(
  runtime: PiAcceptanceApplicationRuntime,
  card: CompletionCard,
  decision: PiAcceptanceDecision
): Promise<Issue> {
  assertCompletionCardIntegrity(card);
  const replay = getIssue(runtime.database, card.issue.id);
  if (replay?.status === "done" && applied(runtime.database, card.issue.id, card.fingerprint)) {
    const matterId = matterOfIssue(runtime.database, replay.id);
    const hadDraft = Boolean(getActionProposal(runtime.database, completionReplyProposalId(replay.id)));
    const reply = await resumeCompletionReply(runtime.database, replay, card.fingerprint, card.final_message);
    if (matterId !== null) linkNewDrafts(runtime.database, matterId, hadDraft ? "" : (reply?.id ?? ""));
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
        rationale: runIDs.size >= 2 ? bt("b.runner.piAcceptanceApplication.2", { problem }) : problem,
        follow_up_prompt: `${problem} 仅 prior_evidence 中 reusable 且输入/环境覆盖范围已确认的原始命令可复用；若只是报告字段缺失，不重复执行这些命令。revalidation_required 按 reasons 选择必要补验；revalidation_commands 是来源索引，不得自动重放修改或外部副作用。`, unmet_requirements: [problem] };
    }
  }
  if (effectiveDecision.decision === "accept") {
    // 主人自己在验收卡上点了接受：主人的结论直接生效。
    if (card.human_review?.action === "accept" && card.human_review.request.kind === "acceptance") return acceptIssue(runtime, card, effectiveDecision);
    return holdForBrain(runtime, card, effectiveDecision);
  }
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
      rationale: bt("b.runner.piAcceptanceApplication.3", { noProgressStreak: continuation.noProgressStreak, rationale: effectiveDecision.rationale }),
      user_question: bt("b.runner.piAcceptanceApplication.4", { title: card.issue.title, noProgressStreak: continuation.noProgressStreak, stuckPoint: stuckPoint(effectiveDecision) }),
      unmet_requirements: [
        ...effectiveDecision.unmet_requirements,
        bt("b.runner.piAcceptanceApplication.5")
      ]
    });
  }
  if (continuation.continuationCount > MAX_AUTOMATIC_SAME_SESSION_CONTINUATIONS) {
    return requestUser(runtime, card, {
      ...effectiveDecision,
      decision: "needs_user",
      human_review_kind: card.provider_outcome.outcome === "completed" ? "acceptance" : "decision",
      rationale: bt("b.runner.piAcceptanceApplication.6", { value: continuation.continuationCount - 1, rationale: effectiveDecision.rationale }),
      user_question: bt("b.runner.piAcceptanceApplication.9", { title: card.issue.title, value: continuation.continuationCount - 1, stuckPoint: stuckPoint(effectiveDecision), value2: card.provider_outcome.outcome === "completed" ? bt("b.runner.piAcceptanceApplication.7") : bt("b.runner.piAcceptanceApplication.8") }),
      unmet_requirements: [
        ...effectiveDecision.unmet_requirements,
        bt("b.runner.piAcceptanceApplication.10")
      ]
    });
  }
  return continueSameSession(runtime, card, effectiveDecision);
}

/**
 * v0.4.0 M2.8：验收只取证，结论交大脑（大纲 §5）。验收判通过后 issue 不标完成，停在 in_progress，
 * 把结论和证据写成事项的 issue_accepted 待决事件（awaiting_your_call）。大脑对照发起人原话（没有原话就对照 issue 本身的要求）下结论：
 * 认可就照常决定（推送 / 简报 / 结案），没达到就 matter_redispatch 让原执行者接着改；回合结束后由
 * runner/brainAcceptance.ts 按结论把 issue 标完成或续跑。大脑回合失败时兜底采纳验收结论（issue 完成，事项不结案）。
 * 写事项事件失败时不卡住 issue，直接按验收结论完成。
 */
async function holdForBrain(runtime: PiAcceptanceApplicationRuntime, card: CompletionCard, decision: PiAcceptanceDecision): Promise<Issue> {
  const db = runtime.database;
  if (heldFingerprint(db, card.issue.id) === card.fingerprint) return mustGetIssue(db, card.issue.id); // 同一张卡重放：已在等大脑。
  recordDecision(db, card, decision);
  recordIssueCompletionCard(db, card, "brain_hold");
  const issue = mustGetIssue(db, card.issue.id);
  recordIssueEvent(db, issue.id, PI_ACCEPTANCE_HELD_EVENT, { card_fingerprint: card.fingerprint, decision, run_id: card.run.id });
  const matterId = recordMatterOutcome(db, issue, () => recordIssueAccepted(db, issue, {
    resultSummary: decision.result_summary ?? "", fingerprint: card.fingerprint, awaitingBrain: true
  }));
  if (matterId === null) return acceptIssue(runtime, card, decision);
  // 方案 A：在等大脑审核前先把发给原消息发起人的回复草稿准备好并挂到 Matter（卡片在大脑放行前暂不曝光），
  // 让大脑汇报完成结果时就能一次性顺带询问是否发送给对方；起草失败不阻塞挂起，acceptIssue 时仍会兜底补齐。
  await preDraftCompletionReply(db, issue, matterId, card, decision);
  return issue;
}

async function preDraftCompletionReply(
  db: RunnerDatabase, issue: Issue, matterId: number, card: CompletionCard, decision: PiAcceptanceDecision
): Promise<void> {
  try {
    const reply = await draftCompletionReply(
      db, issue, { summary: decision.result_summary ?? decision.rationale },
      { finalMessage: card.final_message, allowHeld: true }
    );
    if (reply) syncMatterLinks(db);
  } catch (error) {
    console.warn(JSON.stringify({ event: "matter_predraft_completion_reply_failed", issue_id: issue.id, matter_id: matterId, error: error instanceof Error ? error.message : String(error) }));
  }
}

/** Host 代为转人工时，给用户看的“卡在哪”：取第一条未满足项，没有则取验收理由，限长并补句号。 */
function stuckPoint(decision: PiAcceptanceDecision): string {
  const text = (decision.unmet_requirements[0] ?? decision.rationale).trim().slice(0, 300);
  return /[。！？.!?]$/.test(text) ? text : bt("b.runner.piAcceptanceApplication.11", { text });
}

/** 拼装验收反馈段落；当理由、未满足项与具体后续完全相同时去重，避免把同一段指令重复发给执行者。 */
function decisionFeedbackLines(decision: PiAcceptanceDecision, fallbackFollowUp: string): string[] {
  const followUp = (decision.follow_up_prompt ?? "").trim();
  const rationale = decision.rationale.trim();
  const unmet = [...new Set(
    decision.unmet_requirements
      .map((item) => item.trim())
      .filter((item) => item.length > 0 && item !== followUp && item !== rationale)
  )];
  return [
    rationale && rationale !== followUp ? `理由：${rationale}` : "",
    unmet.length > 0 ? `未满足项：${unmet.join("；")}` : "",
    `具体后续：${followUp || fallbackFollowUp}`
  ].filter(Boolean);
}

export function continuationPrompt(
  issue: Issue,
  decision: PiAcceptanceDecision,
  humanReview: CompletionCard["human_review"]
): string {
  return [
    `继续处理 Issue #${issue.id}：${issue.title}`,
    "",
    "原始 Issue 目标、验收标准与限制（结合下方已认证人类决定解释）：",
    issue.description.trim() || issue.title,
    "",
    "这是 PI 对上一 Run 小结卡片的验收结论。必须在同一个 Provider Session 的新 Run/Turn 中继续，不得创建新的业务 Issue 或 Verifier Issue。",
    "PI 在理由或具体后续中对执行偏差作出的决定，即满足 Issue 里「发现不一致就停下确认」类条款；按该决定继续，不要就同一偏差再次报告 needs_user。",
    humanReviewContext(humanReview),
    `验收动作：${decision.decision}`,
    ...decisionFeedbackLines(decision, "修复上述问题并补充最小充分的真实验证。"),
    "",
    issueExecutionContextFull(issue.id),
    "先读取当前工作区，避免重复已经成功的步骤。完成后报告改动文件、命令和退出码。Runner Host 负责最终状态写回。",
    "最终回复写给主人，直接说清结果：已满足 Issue 目标就说做完了（包括不需要代码或工具的回答与解释，把答案本身写出来）；失败就说失败和原因；只有确实缺少新的用户输入、授权、凭据或决策时才说卡在哪，写出具体问题和建议。不要因为任务是对话或没有仓库改动就说需要用户。"
  ].filter(Boolean).join("\n");
}

export function retryPrompt(issue: Issue, decision: PiAcceptanceDecision, humanReview: CompletionCard["human_review"]): string {
  return [
    `重新处理 Issue #${issue.id}：${issue.title}`,
    "",
    "原始 Issue 目标、验收标准与限制（结合下方已认证人类决定解释）：",
    issue.description.trim() || issue.title,
    "",
    "PI 已确认原 Provider Session 无法可靠继续，因此这是同一个 Issue 的新 Session。不要创建新的业务 Issue 或 Verifier Issue。",
    humanReviewContext(humanReview),
    ...decisionFeedbackLines(decision, "读取当前工作区，完成剩余工作并执行最小充分验证。"),
    "",
    issueExecutionContextFull(issue.id),
    "必须先读取当前工作区和已有改动，避免重复或覆盖已完成步骤。Runner Host 负责最终状态写回。",
    "最终回复写给主人，直接说清结果：已满足 Issue 目标就说做完了（包括不需要代码或工具的回答与解释，把答案本身写出来）；失败就说失败和原因；只有确实缺少新的用户输入、授权、凭据或决策时才说卡在哪，写出具体问题和建议。不要因为任务是对话或没有仓库改动就说需要用户。"
  ].filter(Boolean).join("\n");
}

export function humanReviewContext(review: CompletionCard["human_review"]): string {
  if (!review) return "";
  return [
    bt("b.runner.piAcceptanceApplication.12", { kind: review.request.kind }),
    bt("b.runner.piAcceptanceApplication.13", { question: review.request.question }),
    bt("b.runner.piAcceptanceApplication.14", { action: review.action }),
    review.comment ? bt("b.runner.piAcceptanceApplication.15", { comment: review.comment }) : ""
  ].filter(Boolean).join("\n");
}

/** 写事项事件失败不能挡住验收（issue 状态已落库）；记一行错误，验收结论仍在 issue 事件里。 */
function recordMatterOutcome(db: RunnerDatabase, issue: Issue, write: () => number): number | null {
  try { return write(); }
  catch (error) {
    console.error(JSON.stringify({ event: "matter_issue_outcome_failed", issue_id: issue.id, error: error instanceof Error ? error.message : String(error) }));
    return null;
  }
}

/** 起草可能比主 Pi 回合晚：草稿挂上后再写一条待决事件，让主 Pi 决定要不要提醒主人回一句。 */
function linkNewDrafts(db: RunnerDatabase, matterId: number, draftId: string): void {
  try {
    syncMatterLinks(db);
    if (draftId) appendMatterEvent(db, { matterId, kind: "draft_created", dedupeKey: `draft_created:${draftId}`, needsDecision: true, payload: { draft_id: draftId } });
  }
  catch (error) { console.error(JSON.stringify({ event: "matter_link_drafts_failed", error: error instanceof Error ? error.message : String(error) })); }
}

function matterOfIssue(db: RunnerDatabase, issueId: number): number | null {
  try { syncMatterLinks(db); return matterForEntity(db, "issue", issueId); }
  catch { return null; }
}
