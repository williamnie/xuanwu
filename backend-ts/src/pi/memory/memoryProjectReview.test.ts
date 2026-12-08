import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { createProject } from "../../db/repositories/projects.ts";
import { queueProjectMemoryReviews, runProjectMemoryReview } from "./memoryProjectReview.ts";

const open = useTestDatabase("memory-project-review-");

test("weekly review queues once and hard-deletes expired inferred memory with suppression", async () => {
  const db = await open();
  createProject(db, { id: "demo", name: "demo", cwd: "/var/tmp", provider: "codex" });
  const now = new Date("2026-12-09T00:00:00Z");
  db.sqlite.run(`insert into pi_memory_items
    (id, scope, scope_id, kind, content, authority, expires_at, created_at, updated_at, memory_key)
    values ('old','project','demo','project_fact','过期环境事实','source_inferred',?,?,?,'old-key')`,
  ["2026-12-01T00:00:00Z", now.toISOString(), now.toISOString()]);
  expect(queueProjectMemoryReviews(db, now)).toBe(1);
  expect(queueProjectMemoryReviews(db, now)).toBe(0);
  expect(runProjectMemoryReview(db, now)).toBe(true);
  expect(runProjectMemoryReview(db, now)).toBe(false);
  expect(db.sqlite.query("select id from pi_memory_items where id = 'old'").get()).toBeNull();
  expect(db.sqlite.query("select memory_id from pi_memory_suppressions where memory_id = 'old'").get()).toBeTruthy();
});
