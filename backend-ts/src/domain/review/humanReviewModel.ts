import type { RunnerDatabase } from "../../db/database.ts";
import { listIssueEvents } from "../../db/repositories/issueEvents.ts";
import { getIssue, type Issue } from "../../db/repositories/issues.ts";
import { ProjectNotFoundError } from "../../db/repositories/projects.ts";
import type { EventBus } from "../../events/bus.ts";
import { type ExecutorProvider, type ExecutorProviderId } from "../../providers/types.ts";
import { type PiAcceptanceActivity } from "./piAcceptanceActivity.ts";
import { cleanString, objectValue, stringList, positiveInteger as positiveIntegerOrZero } from "../../util/values.ts";
import { jsonObject as objectPayload } from "../../util/json.ts";
import { bt } from "../../i18n/text.ts";

export const HUMAN_REVIEW_EVENT_TYPES = {
  requested: "issue.human_review_requested.v1",
  redundantClosed: "issue.human_review_redundant_closed.v1",
  restored: "issue.human_review_restored.v1",
  revisionResumeFailed: "issue.human_revision_resume_failed.v1",
  revisionResumed: "issue.human_revision_resumed.v1",
  revisionRequested: "issue.human_revision_requested.v1",
  superseded: "issue.human_review_superseded.v1"
} as const;

export type HumanReviewRequest = {
  acceptance_summary: string[];
  consequences: string;
  created_at: string;
  evidence_refs: string[];
  excluded_scope: string[];
  id: string;
  issue_id: number;
  kind: "decision" | "acceptance" | "risk_acceptance";
  origin_card_fingerprint: string;
  origin_run_id: string;
  question: string;
  recommendation: string;
  revision: number;
  status: "open" | "accepted" | "changes_requested" | "rejected" | "superseded";
};

export type IssueDecisionProjection = {
  owner: "human" | "pi";
  phase:
    | "human_review"
    | "pi_error"
    | "pi_queued"
    | "pi_continuing"
    | "pi_deciding"
    | "pi_waiting"
    | "complete";
  activity: PiAcceptanceActivity | null;
  request: HumanReviewRequest | null;
};

export type CreateHumanReviewRequestInput = {
  acceptance_summary?: unknown;
  consequences?: unknown;
  evidence_refs?: unknown;
  excluded_scope?: unknown;
  kind?: unknown;
  question?: unknown;
  recommendation?: unknown;
};

export type ReopenIncorrectAcceptanceInput = CreateHumanReviewRequestInput & {
  recovery_reason?: unknown;
  reopen_accepted_request_id?: unknown;
  reopen_accepted_revision?: unknown;
};

export type HumanReviewRuntime = {
  bus?: Pick<EventBus, "publish">;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
};

export class HumanReviewConflictError extends Error {}

export function revisionPrompt(issue: Issue, request: HumanReviewRequest, feedback: string): string {
  return [
    `继续处理 Issue #${issue.id}：${issue.title}`,
    "",
    "这是已认证的人类验收调整意见。必须在当前 Session 中继续，但把本次工作记录为新的 Run/Turn；不要改写此前 Run 的历史。",
    `原审批问题：${request.question}`,
    `人类调整意见：${feedback}`,
    "",
    "请基于意见修改交付，执行最小充分验证，并更新证据。能由 PI/验证器确定的事项应自主验收；只有仍存在无法自主决定的产品、风险或范围取舍时，才创建一条新的、问题明确的人类验收请求。",
    "不得把调整意见解释为绕过权限、验证、范围或安全门禁。"
  ].join("\n");
}

export function humanReviewNotificationText(issue: Issue, request: HumanReviewRequest): string {
  return [
    bt("b.domain.review.humanReviewModel.3", { title: issue.title, id: issue.id, value: request.kind === "acceptance" ? bt("b.domain.review.humanReviewModel.1") : bt("b.domain.review.humanReviewModel.2") }),
    request.question,
    request.recommendation ? bt("b.domain.review.humanReviewModel.4", { recommendation: request.recommendation }) : "",
    request.acceptance_summary.length
      ? bt("b.domain.review.humanReviewModel.6", { value: request.acceptance_summary.join(bt("b.domain.review.humanReviewModel.5")) })
      : "",
    request.excluded_scope.length
      ? bt("b.domain.review.humanReviewModel.7", { value: request.excluded_scope.join(bt("b.domain.review.humanReviewModel.5")) })
      : "",
    request.consequences ? bt("b.domain.review.humanReviewModel.8", { consequences: request.consequences }) : "",
    humanReviewReplyHint(request.kind)
  ].filter(Boolean).join("\n");
}

/** 回复方式随审批类型变化：只有“是否接受当前交付”才是三选一，其余情况直接回答问题即可。 */
export function humanReviewReplyHint(kind: HumanReviewRequest["kind"]): string {
  if (kind === "acceptance") return bt("b.domain.review.humanReviewModel.9");
  if (kind === "risk_acceptance") return bt("b.domain.review.humanReviewModel.10");
  return bt("b.domain.review.humanReviewModel.11");
}

export function requestFromPayload(payload: Record<string, unknown>, fallbackCreatedAt: string): HumanReviewRequest | null {
  const id = cleanString(payload.id);
  const issueID = positiveIntegerOrZero(payload.issue_id);
  const question = cleanString(payload.question);
  const revision = positiveIntegerOrZero(payload.revision);
  if (!id || !issueID || !question || !revision) return null;
  return {
    acceptance_summary: stringList(payload.acceptance_summary),
    consequences: cleanString(payload.consequences),
    created_at: cleanString(payload.created_at) || fallbackCreatedAt,
    evidence_refs: stringList(payload.evidence_refs),
    excluded_scope: stringList(payload.excluded_scope),
    id,
    issue_id: issueID,
    kind: reviewKind(payload.kind),
    origin_card_fingerprint: cleanString(payload.origin_card_fingerprint)
      || completionCardFingerprint(stringList(payload.evidence_refs)),
    origin_run_id: cleanString(payload.origin_run_id),
    question,
    recommendation: cleanString(payload.recommendation),
    revision,
    status: "open"
  };
}

export function reviewOrigin(
  db: RunnerDatabase,
  issueID: number,
  evidenceRefs: string[]
): { cardFingerprint: string; runID: string } {
  const cardFingerprint = completionCardFingerprint(evidenceRefs);
  if (cardFingerprint === "") return { cardFingerprint: "", runID: "" };
  const event = listIssueEvents(db, issueID, {
    limit: 100,
    types: ["issue.completion_card.v1"]
  }).find((candidate) => cleanString(objectPayload(candidate.payload).fingerprint) === cardFingerprint);
  const card = objectValue(objectPayload(event?.payload ?? "").card);
  return {
    cardFingerprint,
    runID: cleanString(objectValue(card.run).id)
  };
}

function completionCardFingerprint(evidenceRefs: string[]): string {
  return evidenceRefs
    .map((reference) => reference.match(/^completion-card:([a-f0-9]{64})$/)?.[1] ?? "")
    .find(Boolean) ?? "";
}

export function reviewKind(value: unknown): HumanReviewRequest["kind"] {
  const kind = cleanString(value);
  return kind === "decision" || kind === "risk_acceptance" ? kind : "acceptance";
}

export function normalizeAction(value: unknown): "accept" | "reject" | "request_changes" {
  const action = cleanString(value).replaceAll("-", "_");
  if (action === "accept" || action === "reject" || action === "request_changes") return action;
  throw new Error(bt("b.domain.review.humanReviewModel.12"));
}

export function positiveInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(bt("b.domain.review.humanReviewModel.13", { label }));
  }
  return value;
}

export function requiredText(value: unknown, label: string): string {
  const text = cleanString(value);
  if (text === "") throw new Error(bt("b.domain.review.humanReviewModel.14", { label }));
  return text;
}

export function mustGetIssue(db: RunnerDatabase, issueID: number): Issue {
  const issue = getIssue(db, issueID);
  if (!issue) throw new ProjectNotFoundError();
  return issue;
}
