import type { RunnerDatabase } from "../db/database.ts";
import type { EventBus } from "../events/bus.ts";
import { createIssueComment, recordIssueEvent } from "../db/repositories/issueEvents.ts";
import { getIssue, listIssueRuns, type Issue } from "../db/repositories/issues.ts";
import { updateIssue } from "../db/repositories/issueUpdate.ts";
import { getProject } from "../db/repositories/projects.ts";
import { readProjectIssueDependencies } from "../domain/work/issueDependency.ts";
import { isManualWork } from "../domain/work/manualWork.ts";
import {
  DISPATCH_REVIEW_EVENT,
  DISPATCH_REVIEW_FAILED_EVENT,
  dispatchReviewFingerprint,
  dispatchReviewSatisfied,
  markDispatchReviewerActive,
  type DispatchReviewRecord
} from "../domain/work/dispatchReview.ts";
import { publishPiNeedsUserNotification } from "../notifications/piNotifier.ts";
import type { PiDispatchReviewRequest, PiDispatchReviewResult } from "../pi/issues/issueDispatchReview.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../providers/types.ts";
import { evaluateQueueCandidate } from "./queueEligibility.ts";
import { startProjectLoop } from "./projectLoopManager.ts";
import { redactSensitiveText } from "../util/redact.ts";
import { bt } from "../i18n/text.ts";

export type PiIssueDispatchReviewer = (request: PiDispatchReviewRequest) => Promise<PiDispatchReviewResult>;

export type IssueDispatchReviewCycleResult = { failed: number; held: number; ready: number; reviewed: number };

type CycleInput = {
  bus?: EventBus;
  database: RunnerDatabase;
  maxReviews?: number;
  now?: Date;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
  review: PiIssueDispatchReviewer;
};

const inFlight = new Set<number>();

/** 每个 agentic 周期审查少量待派发 Issue；结果写事件，通过后唤醒项目队列。 */
export async function runIssueDispatchReviewOnce(input: CycleInput): Promise<IssueDispatchReviewCycleResult> {
  markDispatchReviewerActive((input.now ?? new Date()).getTime());
  const result: IssueDispatchReviewCycleResult = { failed: 0, held: 0, ready: 0, reviewed: 0 };
  for (const issue of dispatchReviewCandidates(input.database).slice(0, input.maxReviews ?? 1)) {
    if (inFlight.has(issue.id)) continue;
    inFlight.add(issue.id);
    try {
      const outcome = await reviewOne(input, issue);
      if (outcome !== "skipped") result.reviewed += 1;
      if (outcome === "ready") result.ready += 1;
      if (outcome === "held") result.held += 1;
      if (outcome === "failed") result.failed += 1;
    } finally {
      inFlight.delete(issue.id);
    }
  }
  return result;
}

export function dispatchReviewCandidates(db: RunnerDatabase): Issue[] {
  const rows = db.sqlite.query<{ id: number; project_id: string }, []>(`
    select id, project_id from issues where status='todo' and attempt_count=0
    order by priority desc, created_at asc, id asc
  `).all();
  const dependenciesByProject = new Map<string, ReturnType<typeof readProjectIssueDependencies>>();
  const candidates: Issue[] = [];
  for (const row of rows) {
    if (!dependenciesByProject.has(row.project_id)) {
      dependenciesByProject.set(row.project_id, readProjectIssueDependencies(db, row.project_id));
    }
    const dependency = dependenciesByProject.get(row.project_id)?.get(row.id);
    if (!dependency || evaluateQueueCandidate({ dependency }).length > 0) continue;
    const issue = getIssue(db, row.id);
    if (!issue || isManualWork(issue) || listIssueRuns(db, issue.id).length > 0) continue;
    if (dispatchReviewSatisfied(db, issue)) continue;
    candidates.push(issue);
  }
  return candidates;
}

async function reviewOne(input: CycleInput, issue: Issue): Promise<"ready" | "held" | "failed" | "skipped"> {
  const fingerprint = dispatchReviewFingerprint(issue);
  let result: PiDispatchReviewResult;
  try {
    result = await input.review({ issue_id: issue.id, fingerprint });
  } catch (error) {
    result = { valid: false, error: error instanceof Error ? error.message : String(error), raw_text: "" };
  }
  const current = getIssue(input.database, issue.id);
  // 审查期间正文被改、已开始或已取消：这次结论作废，下个周期按新状态重来。
  if (!current || current.status !== "todo" || current.attempt_count > 0 || dispatchReviewFingerprint(current) !== fingerprint) return "skipped";
  if (!result.valid) {
    if (result.stale) return "skipped";
    recordIssueEvent(input.database, issue.id, DISPATCH_REVIEW_FAILED_EVENT, { fingerprint, error: redactSensitiveText(result.error).slice(0, 2_000) });
    // 连续失败即放行：审查是减少卡住的手段，不能自己变成新的卡点。
    if (dispatchReviewSatisfied(input.database, current)) wakeProject(input, current.project_id);
    return "failed";
  }
  const record: DispatchReviewRecord = {
    fingerprint,
    verdict: result.review.verdict,
    rationale: result.review.rationale,
    notes: result.review.notes,
    ...(result.review.user_question ? { user_question: result.review.user_question } : {}),
    ...(result.review.recommendation ? { recommendation: result.review.recommendation } : {})
  };
  recordIssueEvent(input.database, issue.id, DISPATCH_REVIEW_EVENT, record);
  if (record.verdict === "ready") {
    wakeProject(input, current.project_id);
    return "ready";
  }
  holdForHuman(input, current, record);
  return "held";
}

function holdForHuman(input: CycleInput, issue: Issue, record: DispatchReviewRecord): void {
  const question = record.user_question ?? record.rationale;
  const body = [
    bt("b.runner.issueDispatchReviewCoordinator.1"),
    question,
    record.recommendation ? bt("b.runner.issueDispatchReviewCoordinator.2", { recommendation: record.recommendation }) : "",
    bt("b.runner.issueDispatchReviewCoordinator.3")
  ].filter(Boolean).join("\n\n");
  createIssueComment(input.database, issue.id, { author: "agent", body });
  const held = updateIssue(input.database, issue.id, { status: "triage" });
  const project = getProject(input.database, issue.project_id);
  publishPiNeedsUserNotification({
    actionID: `dispatch-review:${issue.id}:${record.fingerprint.slice(0, 12)}`,
    bus: input.bus,
    database: input.database,
    issue: { id: held.id, project_id: held.project_id, status: held.status, title: held.title },
    message: question,
    nextStep: bt("b.runner.issueDispatchReviewCoordinator.4"),
    project: { id: issue.project_id, name: project?.name || issue.project_id },
    userFacingMessage: record.recommendation ? bt("b.runner.issueDispatchReviewCoordinator.5", { question, recommendation: record.recommendation }) : question
  });
}

function wakeProject(input: CycleInput, projectID: string): void {
  startProjectLoop({ bus: input.bus, database: input.database, providers: input.providers }, projectID);
}

