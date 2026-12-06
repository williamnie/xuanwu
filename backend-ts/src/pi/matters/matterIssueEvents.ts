/**
 * v0.4.0 M1 T5 / M2.8：验收只取证，结论交给大脑（大纲 §5，M1 设计 D4、D5）。
 * - 验收通过：issue 先不标完成，写 issue_accepted 待决事件（awaiting_your_call），大脑对照发起人原话下结论：
 *   认可就决定推送、进简报还是不说、结不结案；没达到就让原执行者接着改（见 matterHeldAcceptance.ts、runner/brainAcceptance.ts）。
 * - 要主人拍板：主人已经从验收的待确认卡片知道了（「需要你批准」类推送 D4 不动），这里只把事项标成等主人、记一条事件，
 *   大脑之后看这件事时知道卡在哪，不重复推送。
 * - 失败：写 issue_failed 待决事件，由大脑决定补派、问主人还是进简报。
 * 每个 issue 都在某件事里：回填窗口外的老 issue 到这里时单独建一件（ensureIssueMatter）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import type { Issue } from "../../db/repositories/issues.ts";
import { ensureIssueMatter } from "./matterLinking.ts";
import { appendMatterEvent, getMatter, setMatterStatus } from "./matterStore.ts";

export const ISSUE_NEEDS_OWNER_EVENT = "issue_needs_owner";
export const ISSUE_FAILED_EVENT = "issue_failed";

export function recordIssueAccepted(db: RunnerDatabase, issue: Issue, input: { resultSummary: string; fingerprint: string; awaitingBrain?: boolean; now?: Date }): number {
  const matterId = ensureIssueMatter(db, issue, input.now);
  appendMatterEvent(db, {
    matterId, kind: "issue_accepted", dedupeKey: `issue:${issue.id}:accepted:${input.fingerprint.slice(0, 16)}`, needsDecision: true, now: input.now,
    payload: { issue_id: issue.id, title: issue.title, result_summary: input.resultSummary.trim(), ...(input.awaitingBrain ? { awaiting_your_call: true } : {}) }
  });
  return matterId;
}

export function recordIssueNeedsOwner(db: RunnerDatabase, issue: Issue, input: { question: string; fingerprint: string; now?: Date }): number {
  const matterId = ensureIssueMatter(db, issue, input.now);
  db.sqlite.transaction(() => {
    const matter = getMatter(db, matterId);
    if (matter && matter.status !== "done" && matter.status !== "dropped") setMatterStatus(db, matterId, "waiting_user", input.now);
    appendMatterEvent(db, {
      matterId, kind: ISSUE_NEEDS_OWNER_EVENT, dedupeKey: `issue:${issue.id}:needs_owner:${input.fingerprint.slice(0, 16)}`, now: input.now,
      payload: { issue_id: issue.id, title: issue.title, question: input.question.trim().slice(0, 1000) }
    });
  })();
  return matterId;
}

export function recordIssueFailed(db: RunnerDatabase, issue: Issue, input: { reason: string; fingerprint: string; now?: Date }): number {
  const matterId = ensureIssueMatter(db, issue, input.now);
  appendMatterEvent(db, {
    matterId, kind: ISSUE_FAILED_EVENT, dedupeKey: `issue:${issue.id}:failed:${input.fingerprint.slice(0, 16)}`, needsDecision: true, now: input.now,
    payload: { issue_id: issue.id, title: issue.title, reason: input.reason.trim().slice(0, 1000) }
  });
  return matterId;
}
