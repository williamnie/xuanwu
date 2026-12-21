import { createHash } from "node:crypto";
import type { RunnerDatabase } from "../../db/database.ts";
import { listIssueEvents } from "../../db/repositories/issueEvents.ts";
import type { Issue } from "../../db/repositories/issues.ts";
import { isManualWork } from "./manualWork.ts";

// 派发前审查：Issue 第一次 Run 前由 PI 读代码核对正文（路径、读写方、基线、数据约束、条款自洽、跨单前提）。
// #1051–#1097 批次多数人工确认停在动手前、建单时即可查出；依赖完成后再核对，能看到上游真实落地的代码。
export const DISPATCH_REVIEW_EVENT = "issue.pi_dispatch_review.v1";
export const DISPATCH_REVIEW_FAILED_EVENT = "issue.pi_dispatch_review_failed.v1";
export const DISPATCH_REVIEW_MAX_FAILURES = 2;
// 审查者在本进程的 agentic 周期里运行；它停了就不拦派发，避免为了少卡住反而新增卡住。
const REVIEWER_ACTIVE_WINDOW_MS = 15 * 60_000;
// 限制派发前审查注入长度，避免把简单任务的执行 prompt 撑爆。
const MAX_NOTE_CHARS = 1_200;
const MAX_INJECTED_NOTES = 4;

export type DispatchReviewVerdict = "ready" | "hold";

export type DispatchReviewRecord = {
  fingerprint: string;
  verdict: DispatchReviewVerdict;
  rationale: string;
  notes: string[];
  user_question?: string;
  recommendation?: string;
};

let reviewerHeartbeatAt = 0;

export function markDispatchReviewerActive(now: number = Date.now()): void {
  reviewerHeartbeatAt = now;
}

export function resetDispatchReviewerForTest(): void {
  reviewerHeartbeatAt = 0;
}

export function dispatchReviewerActive(now: number = Date.now()): boolean {
  if (process.env.XUANWU_PI_DISPATCH_REVIEW?.trim().toLowerCase() === "off") return false;
  return reviewerHeartbeatAt > 0 && now - reviewerHeartbeatAt <= REVIEWER_ACTIVE_WINDOW_MS;
}

export function dispatchReviewFingerprint(issue: Pick<Issue, "title" | "description">): string {
  return createHash("sha256").update(`${issue.title.trim()}\n\n${issue.description.trim()}`).digest("hex");
}

type ReviewState = {
  review: (DispatchReviewRecord & { event_id: number }) | null;
  failures: number;
  enqueuedAfterHold: boolean;
};

function readReviewState(db: RunnerDatabase, issue: Issue, fingerprint: string): ReviewState {
  const events = listIssueEvents(db, issue.id, {
    types: [DISPATCH_REVIEW_EVENT, DISPATCH_REVIEW_FAILED_EVENT, "issue.status_changed"],
    hydrateArtifacts: false
  });
  let review: ReviewState["review"] = null;
  let failures = 0;
  let enqueuedAfterHold = false;
  for (const event of events) {
    const payload = parsePayload(event.payload);
    if (event.type === "issue.status_changed") {
      if (review?.verdict === "hold" && payload.status === "todo") enqueuedAfterHold = true;
      continue;
    }
    if (payload.fingerprint !== fingerprint) continue;
    if (event.type === DISPATCH_REVIEW_FAILED_EVENT) {
      failures += 1;
      continue;
    }
    review = { ...(payload as unknown as DispatchReviewRecord), event_id: event.id };
    enqueuedAfterHold = false;
  }
  return { review, failures, enqueuedAfterHold };
}

/** 是否已允许第一次 Run：审查通过、人看过暂缓理由后重新入队、轻量聊天分拣单（无上游依赖）、或审查连续失败（放行）。 */
export function dispatchReviewSatisfied(db: RunnerDatabase, issue: Issue): boolean {
  if (issue.attempt_count > 0 || createdByRecurringSchedule(db, issue.id) || isLightweightInboxIssue(db, issue)) return true;
  const state = readReviewState(db, issue, dispatchReviewFingerprint(issue));
  if (state.failures >= DISPATCH_REVIEW_MAX_FAILURES) return true;
  if (!state.review) return false;
  return state.review.verdict === "ready" || state.enqueuedAfterHold;
}

/** 队列闸门：审查者在线时，未审过当前正文的 Issue 不开始第一次 Run。 */
export function dispatchReviewPending(db: RunnerDatabase, issue: Issue, now: number = Date.now()): boolean {
  if (!dispatchReviewerActive(now)) return false;
  if (issue.status !== "todo" || issue.attempt_count > 0 || isManualWork(issue)) return false;
  return !dispatchReviewSatisfied(db, issue);
}

/** 执行器提示词里的 PI 派发前核对结果；只给与当前正文对应的审查。 */
export function dispatchReviewPromptSection(db: RunnerDatabase, issue: Issue): string {
  if (issue.attempt_count > 1) return "";
  const { review } = readReviewState(db, issue, dispatchReviewFingerprint(issue));
  if (!review) return "";
  const humanNotes = review.verdict === "hold" ? humanCommentsAfter(db, issue.id, review.event_id) : [];
  // 用户未补评论直接重新入队，等于显式忽略 PI 的暂缓担忧；不再把当时 hold 的负面诊断塞给执行器制造干扰。
  if (review.verdict === "hold" && humanNotes.length === 0) return "";
  if (review.notes.length === 0 && humanNotes.length === 0) return "";
  const lines = [
    "## PI pre-dispatch review",
    ...review.notes.slice(0, MAX_INJECTED_NOTES).map((note) => `- ${note}`)
  ];
  if (humanNotes.length > 0) {
    lines.push("", "PI held this Issue for a human decision; the human re-enqueued it with these comments (authoritative for that decision):");
    lines.push(...humanNotes.map((note) => `- ${note}`));
  }
  return lines.join("\n").slice(0, MAX_NOTE_CHARS);
}

// 周期任务每次生成新 Issue（标题带时间），正文是用户写好的固定目标；逐次审查只增加延迟和花费。
function createdByRecurringSchedule(db: RunnerDatabase, issueID: number): boolean {
  return db.sqlite.query<{ found: number }, [number]>(`select 1 as found from issue_events
    where issue_id=? and type='issue.created' and json_valid(payload)
      and json_extract(payload, '$.automation_id') is not null limit 1`).get(issueID) !== null;
}

/**
 * 不算主人亲手批准的提案批准人：放权自动执行、事实通知。与 http/pi/piInboxAutonomyExecution.ts 的 INBOX_AUTONOMY_ACTOR、
 * pi/matters/factNotice.ts 的 FACT_NOTICE_ACTOR 一致（测试校验），这里不反向依赖 http 层。
 */
export const AUTOMATED_PROPOSAL_APPROVERS: ReadonlySet<string> = new Set(["inbox_autonomy", "xuanwu_fact_notice"]);

const DEPLOY_TITLE = /(?:部署|发布|上线|deploy|release|回滚|rollback)/i;
const ROLLBACK_TITLE = /(?:回滚|rollback)/i;

// 聊天里的单步部署/发布任务（无上游依赖）直接开工，避免建单后干等 1–2 分钟派发前代码审查。
// 分拣提案的标题来自别人发来的消息（不可信）：只有主人亲手批准的才免审，放权自动批准的、回滚类仍走审查。
function isLightweightInboxIssue(db: RunnerDatabase, issue: Issue): boolean {
  if (!issue.source_turn_id.startsWith("inbox_chat:")) return false;
  if (!DEPLOY_TITLE.test(issue.title)) return false;
  if (issue.source_excerpt.startsWith("proposal:")) {
    if (ROLLBACK_TITLE.test(issue.title) || !approvedByOwner(db, issue.source_excerpt)) return false;
  } else if (!issue.source_excerpt.startsWith("skill_run:")) {
    return false;
  }
  if ((issue.dependency_issue_ids?.length ?? 0) > 0) return false;
  const depRow = db.sqlite.query<{ found: number }, [string]>(
    "select 1 as found from work_relations where source_work_id=? and kind='depends_on' limit 1"
  ).get(`xw:work:issues:${issue.id}`);
  return depRow === null;
}

/** 建单的分拣提案已由主人批准（批准人不是放权/事实通知这类自动执行者）。 */
function approvedByOwner(db: RunnerDatabase, sourceExcerpt: string): boolean {
  const proposalId = /^proposal:(\S+)/.exec(sourceExcerpt)?.[1];
  if (!proposalId) return false;
  const row = db.sqlite.query<{ status: string; approved_by: string | null }, [string]>(
    "select status, approved_by from pi_action_proposals where id = ?"
  ).get(proposalId);
  const approver = row?.approved_by?.trim() ?? "";
  return row?.status === "approved" && approver !== "" && !AUTOMATED_PROPOSAL_APPROVERS.has(approver);
}

function humanCommentsAfter(db: RunnerDatabase, issueID: number, eventID: number): string[] {
  return listIssueEvents(db, issueID, { types: ["issue.comment"], afterID: eventID, hydrateArtifacts: false })
    .map((event) => parsePayload(event.payload))
    .filter((payload) => payload.author === "user" && typeof payload.body === "string")
    .map((payload) => String(payload.body).trim())
    .filter(Boolean);
}

function parsePayload(payload: unknown): Record<string, unknown> {
  if (payload && typeof payload === "object") return payload as Record<string, unknown>;
  if (typeof payload !== "string") return {};
  try {
    const parsed = JSON.parse(payload) as unknown;
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}
