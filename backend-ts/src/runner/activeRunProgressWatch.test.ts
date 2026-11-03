import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../db/database.ts";
import { createIssue } from "../db/repositories/issueCreate.ts";
import { listIssueEvents } from "../db/repositories/issueEvents.ts";
import { useDatabaseCleanup } from "../testing/harness.ts";
import { ACTIVE_NO_PROGRESS_EVENT, observeActiveRunsWithoutProgress } from "./activeRunProgressWatch.ts";

const trackDatabase = useDatabaseCleanup();
const roots: string[] = [];
afterEach(async () => {
  while (roots.length > 0) await rm(roots.pop()!, { force: true, recursive: true });
});

const NOW = new Date("2026-11-03T12:00:00Z");

describe("active run progress watch (observe-only)", () => {
  test("records a run that keeps repeating the same failing command, once", async () => {
    const db = await fixture();
    const issueID = runningIssue(db, "2026-11-03T11:00:00Z");
    for (let minute = 45; minute < 55; minute += 2) command(db, issueID, `11:${minute}:00`, "bun test  src/a.test.ts", 1);
    const first = observeActiveRunsWithoutProgress(db, { now: NOW });
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ reason: "repeating_failed_command", repeated_command: "bun test src/a.test.ts", repeated_count: 5, repeated_exit_code: 1 });
    expect(observeActiveRunsWithoutProgress(db, { now: NOW })).toEqual([]);
    const events = listIssueEvents(db, issueID, { types: [ACTIVE_NO_PROGRESS_EVENT] });
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0]!.payload)).toMatchObject({ mode: "observe_only" });
    expect(db.sqlite.query<{ status: string }, [number]>("select status from issues where id=?").get(issueID)?.status).toBe("in_progress");
  });

  test("ignores loops that were resolved, young runs and runs that change files", async () => {
    const db = await fixture();
    const resolved = runningIssue(db, "2026-11-03T11:00:00Z");
    for (let minute = 45; minute < 53; minute += 2) command(db, resolved, `11:${minute}:00`, "bun test", 1);
    command(db, resolved, "11:55:00", "bun test", 0);
    const young = runningIssue(db, "2026-11-03T11:50:00Z");
    for (let minute = 51; minute < 59; minute += 1) command(db, young, `11:${minute}:00`, "make", 2);
    const churnWithEdits = runningIssue(db, "2026-11-03T11:00:00Z");
    for (let second = 0; second < 45; second += 1) command(db, churnWithEdits, `11:50:${String(second).padStart(2, "0")}`, `ls ${second}`, 0);
    logEvent(db, churnWithEdits, "11:51:00", { type: "raw", raw_method: "turn/diff/updated" });
    expect(observeActiveRunsWithoutProgress(db, { now: NOW })).toEqual([]);
  });

  test("records command churn without any file change", async () => {
    const db = await fixture();
    const issueID = runningIssue(db, "2026-11-03T11:00:00Z");
    for (let second = 0; second < 45; second += 1) command(db, issueID, `11:50:${String(second).padStart(2, "0")}`, `grep -r thing ${second}`, 0);
    expect(observeActiveRunsWithoutProgress(db, { now: NOW })).toMatchObject([
      { command_count: 45, file_change_count: 0, reason: "command_churn_without_changes" }
    ]);
  });
});

async function fixture(): Promise<RunnerDatabase> {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-active-run-watch-"));
  roots.push(root);
  const db = await openDatabase({ dbPath: join(root, "runner.sqlite") }).then(trackDatabase);
  db.sqlite.run("insert into projects (id, name, cwd, auto_run, created_at, updated_at) values ('demo', 'demo', ?, 0, '2026-11-03', '2026-11-03')", [root]);
  return db;
}

function runningIssue(db: RunnerDatabase, startedAt: string): number {
  const issue = createIssue(db, { project_id: "demo", status: "in_progress", title: "Busy" });
  db.sqlite.run("insert into issue_runs (id, issue_id, attempt, status, started_at) values (?, ?, 1, 'in_progress', ?)", [
    `run-${issue.id}`, issue.id, startedAt
  ]);
  return issue.id;
}

function command(db: RunnerDatabase, issueID: number, time: string, text: string, exitCode: number): void {
  logEvent(db, issueID, time, {
    command: text,
    payload: { exit_code: exitCode, item_type: "commandExecution", representation: "terminal_tool_observation" },
    provider: "codex",
    type: "raw"
  });
}

function logEvent(db: RunnerDatabase, issueID: number, time: string, payload: Record<string, unknown>): void {
  db.sqlite.run("insert into issue_events (issue_id, type, payload, created_at) values (?, 'issue.log', ?, ?)", [
    issueID, JSON.stringify(payload), `2026-11-03T${time}Z`
  ]);
}
