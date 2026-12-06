import { expect, test } from "bun:test";
import { getIssue } from "../../db/repositories/issues.ts";
import { insertIssue, insertProject, useTestDatabase } from "../../testing/harness.ts";
import { ISSUE_FAILED_EVENT, ISSUE_NEEDS_OWNER_EVENT, recordIssueAccepted, recordIssueFailed, recordIssueNeedsOwner } from "./matterIssueEvents.ts";
import { getMatter, matterForEntity } from "./matterStore.ts";

// v0.4.0 M2.8：验收只取证，结论都交给大脑；每个 issue 都在某件事里。全部为构造数据。
const open = useTestDatabase("matter-issue-events-");
const NOW = new Date("2026-12-06T10:00:00Z");

async function setup(createdAt: string, status = "done") {
  const db = await open();
  insertProject(db);
  const id = insertIssue(db, { title: "修好导出", status, created_at: createdAt, updated_at: createdAt });
  return { db, issue: getIssue(db, id)! };
}

const events = (db: Awaited<ReturnType<typeof open>>, matterId: number) => db.sqlite.query<{ kind: string; needs_decision: number }, [number]>(
  "select kind, needs_decision from matter_events where matter_id = ? order by id").all(matterId);

test("回填窗口外的老 issue 验收通过时也单独建一件事，结果交给大脑，不再走老的单推", async () => {
  const { db, issue } = await setup("2026-10-01T00:00:00Z");
  expect(matterForEntity(db, "issue", issue.id)).toBeNull();
  const matterId = recordIssueAccepted(db, issue, { resultSummary: "导出已恢复", fingerprint: "fp-1", now: NOW });
  expect(matterForEntity(db, "issue", issue.id)).toBe(matterId);
  expect(events(db, matterId)).toEqual([{ kind: "created", needs_decision: 0 }, { kind: "issue_accepted", needs_decision: 1 }]);
  expect(recordIssueAccepted(db, issue, { resultSummary: "导出已恢复", fingerprint: "fp-1", now: NOW })).toBe(matterId);
  expect(events(db, matterId)).toHaveLength(2);
});

test("要主人拍板：事项标成等主人，只记事件不再叫大脑推一遍；失败：叫大脑决定", async () => {
  const { db, issue } = await setup(NOW.toISOString(), "in_progress");
  const matterId = recordIssueNeedsOwner(db, issue, { question: "要合并到 app-dev 吗？", fingerprint: "fp-2", now: NOW });
  expect(getMatter(db, matterId)?.status).toBe("waiting_user");
  expect(events(db, matterId).at(-1)).toEqual({ kind: ISSUE_NEEDS_OWNER_EVENT, needs_decision: 0 });
  recordIssueFailed(db, issue, { reason: "构建失败", fingerprint: "fp-3", now: NOW });
  expect(events(db, matterId).at(-1)).toEqual({ kind: ISSUE_FAILED_EVENT, needs_decision: 1 });
});
