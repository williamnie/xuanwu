import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { EventBus } from "../../events/bus.ts";
import { createDefaultRouter } from "../server.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";

const trackDatabase = useDatabaseCleanup();
const BASE = "http://127.0.0.1:3008";
const roots: string[] = [];

afterEach(async () => { while (roots.length > 0) await rm(roots.pop()!, { force: true, recursive: true }); });

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "schedule-api-"));
  roots.push(root);
  const db = await openDatabase({ stateDir: root }).then(trackDatabase);
  db.sqlite.run(`insert into projects (id, name, cwd, provider, created_at, updated_at)
    values ('demo', 'Demo', '/tmp/demo', 'codex', '2026-07-18T00:00:00.000Z', '2026-07-18T00:00:00.000Z')`);
  const bus = new EventBus();
  const events: string[] = [];
  const stop = bus.observe(event => events.push(event.type));
  const router = createDefaultRouter({ bus, database: db });
  const call = async (path: string, method = "GET", body?: Record<string, unknown>) => {
    const response = await router.handle(new Request(`${BASE}${path}`, {
      ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}), method
    }));
    return { body: await response.json() as Record<string, any>, status: response.status };
  };
  return { call, db, events, stop };
}

describe("schedule API", () => {
  test("one-time Issue schedule: create, list by Issue, reschedule, pause, run now, cancel", async () => {
    const { call, db, events, stop } = await setup();
    try {
      const issue = createIssue(db, { project_id: "demo", status: "triage", title: "Ship the fix" });
      const created = await call("/api/schedules/issue-once", "POST", { issue_id: issue.id, run_at: "2999-01-01 09:00", timezone: "Asia/Shanghai" });
      expect(created.status).toBe(201);
      expect(created.body.schedule).toMatchObject({
        issue: { id: issue.id, status: "triage", title: "Ship the fix" }, kind: "issue_once",
        next_run_at: "2999-01-01T01:00:00.000Z", project_id: "demo", status: "active"
      });
      const id = encodeURIComponent(created.body.schedule.id);
      expect((await call(`/api/schedules?issue_id=${issue.id}`)).body.schedules).toHaveLength(1);

      const moved = await call(`/api/schedules/${id}`, "PATCH", { run_at: "2999-01-02T10:00:00+08:00" });
      expect(moved.body.schedule.next_run_at).toBe("2999-01-02T02:00:00.000Z");
      expect((await call(`/api/schedules/${id}/status`, "POST", { status: "paused" })).body.schedule.status).toBe("paused");
      expect((await call(`/api/schedules/${id}/run-now`, "POST", {})).status).toBe(400);
      await call(`/api/schedules/${id}/status`, "POST", { status: "active" });
      const queued = await call(`/api/schedules/${id}/run-now`, "POST", {});
      expect(queued.status).toBe(202);
      expect(queued.body.schedule.latest_run).toMatchObject({ status: "queued" });
      expect((await call(`/api/schedules/${id}/status`, "POST", { status: "archived" })).body.schedule.status).toBe("archived");
      expect((await call("/api/schedules")).body.schedules).toEqual([]);
      expect(events).toEqual(expect.arrayContaining(["automation.created", "automation.updated", "automation.status_changed", "automation.run_queued"]));
    } finally { stop(); }
  });

  test("recurring schedule validates input and never exposes Workflow internals", async () => {
    const { call, stop } = await setup();
    try {
      const bad = await call("/api/schedules/recurring", "POST", { expression: "* * * * *", goal: "x", project_id: "demo", title: "t", timezone: "UTC" });
      expect(bad.status).toBe(400);
      expect(bad.body.message).toContain("10 分钟");
      expect((await call("/api/schedules/recurring", "POST", { expression: "0 9 * * *", goal: "", project_id: "demo", title: "t" })).status).toBe(400);
      const created = await call("/api/schedules/recurring", "POST", {
        expression: "0 9 * * 1-5", goal: "检查 CI", project_id: "demo", timezone: "UTC", title: "每日 CI 巡检"
      });
      expect(created.status).toBe(201);
      expect(created.body.schedule).toMatchObject({ expression: "0 9 * * 1-5", goal: "检查 CI", kind: "recurring_issue", title: "每日 CI 巡检" });
      expect(created.body.schedule).not.toHaveProperty("workflow_ref");
      expect(created.body.schedule).not.toHaveProperty("mode");
      expect((await call("/api/schedules?kind=recurring_issue")).body.schedules).toHaveLength(1);
      expect((await call("/api/schedules/automation%3Amissing")).status).toBe(404);
    } finally { stop(); }
  });

  test("refuses to schedule an Issue that cannot be enqueued", async () => {
    const { call, db, stop } = await setup();
    try {
      const issue = createIssue(db, { project_id: "demo", status: "triage", title: "Running" });
      db.sqlite.run("update issues set status='in_progress' where id=?", [issue.id]);
      const result = await call("/api/schedules/issue-once", "POST", { issue_id: issue.id, run_at: "2999-01-01T00:00:00Z" });
      expect(result.status).toBe(400);
      expect(result.body.message).toContain("in_progress");
    } finally { stop(); }
  });
});
