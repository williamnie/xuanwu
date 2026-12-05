/**
 * v0.4.0 M1 T5（docs/v0.4.0-m1-design.md D4）：issue 验收通过不再直接推送，改为给它那件事写一条待决事件，
 * 由主 Pi 决定推送、进简报还是不说。issue 不在任何一件事里（比如超出 14 天回填窗口）时返回 null，调用方走原路径。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import type { Issue } from "../../db/repositories/issues.ts";
import { syncMatterLinks } from "./matterLinking.ts";
import { appendMatterEvent, matterForEntity } from "./matterStore.ts";

export function recordIssueAccepted(db: RunnerDatabase, issue: Issue, input: { resultSummary: string; fingerprint: string; now?: Date }): number | null {
  syncMatterLinks(db, { now: input.now });
  const matterId = matterForEntity(db, "issue", issue.id);
  if (matterId === null) return null;
  appendMatterEvent(db, {
    matterId, kind: "issue_accepted", dedupeKey: `issue:${issue.id}:accepted:${input.fingerprint.slice(0, 16)}`, needsDecision: true, now: input.now,
    payload: { issue_id: issue.id, title: issue.title, result_summary: input.resultSummary.trim() }
  });
  return matterId;
}
