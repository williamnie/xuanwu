import type { RunnerDatabase } from "../../db/database.ts";
import { listIssueEvents } from "../../db/repositories/issueEvents.ts";
import { getIssue, listIssueRuns, listIssues, type Issue, type IssueRun } from "../../db/repositories/issues.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { readIssueDecisionProjection } from "../../domain/review/humanReview.ts";
import { cleanString } from "../../util/values.ts";

// 模型看到的每条约 280 字符（带缩进的 JSON），工具输出上限 8192：25 条以内不会被截断。
// 线上原来默认 50 条，多半被截断，模型还看不到"后面还有"。更多的用 status / project 过滤。
const DEFAULT_ISSUE_LIST_LIMIT = 20;
const MAX_ISSUE_LIST_LIMIT = 25;

type IssueScope = {
  projectId?: string;
  scope?: "global" | "project";
  scopeSource?: string;
  status?: string;
};
type IssueListInput = IssueScope & { limit?: number };
type IssueStatusInput = IssueScope;
type IssueSummary = {
  comment_count: number;
  id: number;
  priority: number;
  project_id: string;
  service_tier: string;
  status: string;
  title: string;
  updated_at: string;
};

// A failed issue is terminal for notification watches, but it is still
// operationally unfinished: a user decision or retry is required before the
// work can be considered completed. Keep these two projections distinct.
const ISSUE_TERMINAL_STATUSES = new Set(["done", "failed", "cancelled"]);
const ISSUE_COMPLETED_STATUSES = new Set(["done", "cancelled"]);
const RECENT_EVENT_LIMIT = 5;
const PREVIEW_CHARS = 320;
const ABSOLUTE_PATH_PATTERN = /(?:\/(?:Users|home|private|var|tmp)\/[^\s"'`,;)]*)/g;

export function createCompactIssueList(db: RunnerDatabase, input: IssueListInput) {
  const issues = listIssues(db, { projectId: input.projectId, status: input.status });
  const limit = issueListLimit(input.limit);
  // 总数、计数和"是否还有更多"放在列表前面：输出被截断时丢的是列表尾部，不是这些。
  return {
    total: issues.length,
    truncated: issues.length > limit,
    limit,
    status_counts: countStatuses(issues),
    scope: issueScope(input),
    source: "issue_list",
    detail_hint: "Use issue_read for full issue body; use issue_execution_status for run/log status.",
    included_fields: ["id", "project_id", "title", "status", "priority", "service_tier", "comment_count", "updated_at"],
    items: issues.slice(0, limit).map(issueSummary)
  };
}

export function createIssueStatusSummary(db: RunnerDatabase, input: IssueStatusInput) {
  const scoped = listIssues(db, { projectId: input.projectId });
  const status = cleanString(input.status);
  const matching = status === "" ? scoped : scoped.filter((issue) => issue.status === status);
  return {
    matching_total: matching.length,
    project_id: cleanString(input.projectId),
    scope: issueScope(input),
    source: "issue_status_summary",
    status_counts: countStatuses(scoped),
    status_filter: status,
    total: scoped.length,
    terminal_status_counts: countStatuses(scoped.filter((issue) => ISSUE_TERMINAL_STATUSES.has(issue.status))),
    unfinished_status_counts: countStatuses(scoped.filter(isUnfinishedIssue)),
    unfinished_total: scoped.filter(isUnfinishedIssue).length
  };
}

function issueScope(input: IssueScope) {
  const projectID = cleanString(input.projectId);
  return {
    kind: input.scope === "project" || projectID !== "" ? "project" : "global",
    project_id: projectID,
    source: cleanString(input.scopeSource) || "tool_input"
  };
}

export function createIssueExecutionStatus(db: RunnerDatabase, issueID: number) {
  const issue = getIssue(db, issueID);
  if (!issue) throw new Error("issue not found");
  const runs = listIssueRuns(db, issue.id);
  const latestRun = runs.at(-1);
  return {
    completion: createIssueCompletionProjection(db, issue, latestRun),
    detail_hint: "Use issue_read only when full description is needed.",
    issue: issueSummary(issue),
    latest_run: latestRun ? runSummary(latestRun) : null,
    recent_events: recentIssueEvents(db, issue.id),
    run_count: runs.length,
    source: "issue_execution_status"
  };
}

export function createIssueCompletionProjection(
  db: RunnerDatabase,
  issue: Issue,
  latestRun: IssueRun | undefined
) {
  const request = latestPiDecisionRequest(db, issue.id);
  const runEnded = Boolean(latestRun?.ended_at);
  const implementationComplete = issue.status === "done";
  const humanReview = readIssueDecisionProjection(db, issue.id).owner === "human";
  const state = issue.status === "done"
    ? "complete"
    : issue.status === "cancelled"
      ? "cancelled"
      : humanReview
        ? "human_review"
        : issue.status === "needs_user" && !runEnded
          ? "needs_user"
          : issue.status === "in_progress" && runEnded
            ? "acceptance_pending"
            : issue.status === "failed" && latestRun?.status === "failed"
              ? "execution_failed"
              : runEnded
                ? "completion_unresolved"
                : latestRun
                  ? "running"
                  : "not_started";
  return {
    blocker: null,
    formal_status: issue.status,
    implementation_complete: implementationComplete,
    next_step: completionNextStep(state),
    retry_recommended: state === "execution_failed",
    state,
    truth_basis: {
      latest_run_id: latestRun?.id ?? null,
      latest_run_status: latestRun?.status ?? null,
      pi_decision_request_event_id: request._event_id ?? null
    }
  };
}

function latestPiDecisionRequest(db: RunnerDatabase, issueID: number): Record<string, unknown> {
  const event = listIssueEvents(db, issueID, {
    hydrateArtifacts: false,
    limit: 1,
    types: ["issue.pi_acceptance_requested.v1"]
  })[0];
  if (!event) return {};
  const payload = jsonObject(event.payload);
  return { ...payload, _event_id: event.id };
}

function completionNextStep(state: string): string {
  if (state === "complete") return "No completion action is required.";
  if (state === "cancelled") return "The Issue is cancelled; no acceptance or automatic retry is required.";
  if (state === "human_review") return "Read the current review request and use human_review_response with its exact id and revision to record the user's decision.";
  if (state === "needs_user") return "Inspect the current Issue and Run before recording a human decision; do not start an automatic retry.";
  if (state === "acceptance_pending") return "Let the issue-scoped PI read the Completion Card and Provider Session, then make one semantic acceptance decision.";
  if (state === "execution_failed") return "Inspect the failed Run and retry only after confirming the failure is retryable.";
  if (state === "running") return "Wait for or inspect the active Run.";
  if (state === "not_started") return "Create or enqueue a Run when execution is requested.";
  return "Inspect the latest Run and request issue-scoped PI acceptance before choosing any retry.";
}

function issueSummary(issue: Issue): IssueSummary {
  return {
    comment_count: issue.comment_count,
    id: issue.id,
    priority: issue.priority,
    project_id: issue.project_id,
    service_tier: issue.service_tier,
    status: issue.status,
    title: safeText(issue.title),
    updated_at: issue.updated_at
  };
}

function runSummary(run: IssueRun) {
  return {
    attempt: run.attempt,
    ended_at: run.ended_at,
    error: preview(run.error),
    exit_reason: safeText(run.exit_reason),
    provider: run.provider,
    provider_session_id: safeText(run.provider_session_id),
    started_at: run.started_at,
    status: run.status
  };
}

function recentIssueEvents(db: RunnerDatabase, issueID: number) {
  return listIssueEvents(db, issueID, {
    hydrateArtifacts: false,
    limit: RECENT_EVENT_LIMIT
  }).reverse().map((event) => ({
    created_at: event.created_at,
    id: event.id,
    payload_preview: preview(event.payload),
    type: event.type
  }));
}

function countStatuses(items: Array<{ status: string }>): Record<string, number> {
  return items.reduce<Record<string, number>>((counts, item) => {
    const status = item.status || "unknown";
    counts[status] = (counts[status] ?? 0) + 1;
    return counts;
  }, {});
}

function isUnfinishedIssue(issue: Issue): boolean {
  return !ISSUE_COMPLETED_STATUSES.has(issue.status);
}

function issueListLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return DEFAULT_ISSUE_LIST_LIMIT;
  return Math.min(Math.max(value, 1), MAX_ISSUE_LIST_LIMIT);
}

function preview(value: string): string {
  const text = safeText(value);
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text;
}

function safeText(value: string): string {
  return redactSensitiveText(value).replace(ABSOLUTE_PATH_PATTERN, "[redacted-path]");
}

function jsonObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}
