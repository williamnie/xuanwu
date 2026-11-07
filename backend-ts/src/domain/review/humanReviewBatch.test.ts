import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedReadApiDatabase, READ_AT } from "../../testing/readApiFixture.ts";
import { getIssuesByIDs } from "../../db/repositories/issues.ts";
import { readIssueDecisionProjection } from "./humanReviewProjection.ts";
import { readIssueDecisionProjections } from "./humanReviewBatch.ts";
const roots: string[] = [];
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });

test("batch Issue decisions equal single readers across statuses, stale activities and the per-Issue 500-event review window", async () => {
  const root = mkdtempSync(join(tmpdir(), "review-batch-")); roots.push(root);
  const db = await seedReadApiDatabase(root, 6, 128, 6);
  try {
    const statuses = ["done", "failed", "needs_user", "in_progress", "cancelled", "needs_user"];
    statuses.forEach((status, index) => db.sqlite.run("update issues set status=? where id=?", [status, index+1]));
    db.sqlite.run("update issues set updated_at='2026-11-06T00:01:00.000Z' where id=2");
    db.sqlite.run(`insert into issue_events(issue_id,type,payload,created_at)
      values(4,'issue.human_revision_requested.v1','{"request_id":"review-4"}',?)`, [READ_AT]);
    for (let index = 0; index < 501; index++) db.sqlite.run(`insert into issue_events(issue_id,type,payload,created_at)
      values(6,'issue.human_review_superseded.v1','{"request_id":"nonexistent"}',?)`, [READ_AT]);
    const issues = getIssuesByIDs(db, [1,2,3,4,5,6]), before = db.sqlite.query("select total_changes() n").get();
    db.sqlite.run("pragma query_only=on");
    const batch = readIssueDecisionProjections(db, issues);
    for (const issue of issues) expect(batch.get(issue.id)).toEqual(readIssueDecisionProjection(db, issue.id));
    expect(batch.get(2)!.activity).toBeNull();
    expect(batch.get(3)).toMatchObject({ owner: "human", phase: "human_review" });
    expect(batch.get(4)).toMatchObject({ owner: "pi", phase: "pi_continuing" });
    expect(batch.get(6)!.request).toBeNull();
    expect(db.sqlite.query("select total_changes() n").get()).toEqual(before);
    expect(readIssueDecisionProjections(db, [])).toEqual(new Map());
  } finally { db.close(); }
});
