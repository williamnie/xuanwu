import { Database, type SQLQueryBindings } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { listIssueRuns } from "../db/repositories/issues.ts";
import { createPiMemoryItem } from "../db/repositories/pi.ts";
import { isProjectLoopActive, startProjectLoop } from "./projectLoopManager.ts";
import { reconcileProviderOutcome } from "./providerOutcome.ts";
import { addIssue, addProject, insertOpenRun, listEventTypes, openFixtureDatabase, ScriptedProvider, settle } from "./projectLoopTestFixtures.ts";

test("a write lock at memory snapshot capture is diagnosed and the failed Run closes after release", async () => {
  const db = await openFixtureDatabase();
  const provider = new ScriptedProvider();
  addProject(db, "demo", provider.id, { auto_run: 1 });
  const issueID = addIssue(db, "demo", "private fixture title");
  createPiMemoryItem(db, { id: "advice", scope: "project", scope_id: "demo", kind: "project_policy", content: "private fixture memory" });
  const otherWriter = new Database(db.path);
  const sqlite = db.sqlite;
  sqlite.run("pragma busy_timeout=5");
  db.sqlite = new Proxy(sqlite, {
    get(target, key) {
      // 记忆不再注入执行者（2026-12-08），开工写完运行信息后紧接着就是冻结记忆快照：锁卡在这一步。
      if (key === "run") return (sql: string, bindings: SQLQueryBindings[] = []) => {
        const result = target.run(sql, bindings);
        if (sql.startsWith("update issue_runs set provider=") && bindings.some(value => String(value).includes('"provider_start"'))) {
          otherWriter.run("begin immediate");
        }
        return result;
      };
      return Reflect.get(target, key);
    }
  });
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    startProjectLoop({ database: db, providers: { [provider.id]: provider } }, "demo");
    await settle(() => log.mock.calls.some(([line]) => String(line).includes('"startup_failure_close_busy"')));
    otherWriter.run("rollback");
    await settle(() => !isProjectLoopActive("demo", db));
    const run = listIssueRuns(db, issueID).at(-1)!;
    expect(listEventTypes(db, issueID)).not.toContain("issue.run_memory_snapshot.v1");
    expect(provider.inputs).toHaveLength(0);
    expect(run.ended_at).not.toBe("");
    expect(run.status).toBe("failed");
    expect(listEventTypes(db, issueID)).toContain("issue.pi_acceptance_requested.v1");
    const lines = log.mock.calls.map(([line]) => String(line));
    const stages = lines.map(line => JSON.parse(line)).filter(entry =>
      entry.issue_id === issueID && entry.issue_run_id === run.id && entry.error_code === "SQLITE_BUSY"
    ).map(entry => entry.stage);
    expect(stages).toEqual(["capture_memory_snapshot", "startup_failure_close_busy"]);
    expect(lines.join("\n")).not.toContain("private fixture");
  } finally {
    log.mockRestore();
    db.sqlite = sqlite;
    otherWriter.close();
  }
});

test("a project loop without an onError callback reports an unexpected claim failure to the process log", async () => {
  const db = await openFixtureDatabase();
  const provider = new ScriptedProvider();
  addProject(db, "demo", provider.id, { auto_run: 1 });
  addIssue(db, "demo", "claim failure");
  db.sqlite.exec(`create trigger reject_run before insert on issue_runs
    begin select raise(abort, 'CODEX_API_KEY=fixture-secret'); end`);
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    startProjectLoop({ database: db, providers: { [provider.id]: provider } }, "demo");
    await settle(() => !isProjectLoopActive("demo", db));
    const lines = log.mock.calls.map(([line]) => String(line));
    expect(lines.map(line => JSON.parse(line))).toContainEqual(expect.objectContaining({
      event: "runner.project_loop_error", projectId: "demo"
    }));
    expect(lines.join("\n")).not.toContain("fixture-secret");
  } finally {
    log.mockRestore();
  }
});

test("a late session recorded while waiting for the write lock keeps ownership of its Run", async () => {
  const db = await openFixtureDatabase();
  addProject(db, "demo", "codex");
  const issueID = addIssue(db, "demo", "late session", { status: "in_progress", attempt_count: 1 });
  insertOpenRun(db, issueID);
  const runID = listIssueRuns(db, issueID)[0]!.id;
  db.sqlite.run("pragma busy_timeout=5");
  const otherWriter = new Database(db.path);
  try {
    otherWriter.run("begin immediate");
    otherWriter.run("update issue_runs set provider_session_id='late-session' where id=?", [runID]);
    const closing = reconcileProviderOutcome({
      database: db, issueID, issueRunID: runID, providerID: "codex", reportedOutcome: { outcome: "failed", reason: "startup failed" }
    });
    otherWriter.run("commit");
    await closing;
    expect(listIssueRuns(db, issueID)[0]).toMatchObject({ ended_at: "", provider_session_id: "late-session", status: "in_progress" });
    expect(listEventTypes(db, issueID)).not.toContain("issue.pi_acceptance_requested.v1");
  } finally {
    otherWriter.close();
  }
});
