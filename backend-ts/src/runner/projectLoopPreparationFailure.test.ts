import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { listIssueRuns } from "../db/repositories/issues.ts";
import { addIssue, addProject, listEventTypes, openFixtureDatabase, runOnce, ScriptedProvider } from "./projectLoopTestFixtures.ts";

test.each([
  ["brief lock", "run_preparation_busy", false],
  ["lock outlasts preparation", "startup_failure_close_busy", false],
  ["session acquired during preparation", "run_preparation_busy", true],
  ["session acquired during failure cleanup", "startup_failure_close_busy", true]
] as const)("%s after claim", async (_label, releaseAt, takeover) => {
  const db = await openFixtureDatabase();
  // 与在线 Core 同用 WAL，让第二个连接可以在第一个连接读取状态时交接会话并提交。
  db.sqlite.query("pragma journal_mode=wal").get();
  const provider = new ScriptedProvider();
  addProject(db, "demo", provider.id);
  const issueID = addIssue(db, "demo", "preparation lock");
  db.sqlite.run("pragma busy_timeout=5");
  const writer = new Database(db.path);
  const log = spyOn(console, "error").mockImplementation(line => {
    if (JSON.parse(String(line)).stage !== releaseAt) return;
    if (takeover) writer.run("update issue_runs set provider_session_id='live-session' where issue_id=?", [issueID]);
    writer.run("commit");
  });
  try {
    const pending = runOnce(db, provider);
    // 领取事务已提交，异步工作区观察尚未返回，准备事务还没拿写锁。
    for (let tick = 0; tick < 100 && !listIssueRuns(db, issueID).length; tick++) await Promise.resolve();
    expect(listIssueRuns(db, issueID)).toHaveLength(1);
    writer.run("begin immediate");
    await pending;
    const [run] = listIssueRuns(db, issueID);
    expect(log.mock.calls.map(([line]) => JSON.parse(String(line)))).toContainEqual(expect.objectContaining({
      issue_id: issueID, issue_run_id: run!.id, stage: "run_preparation_busy", error_code: "SQLITE_BUSY"
    }));
    expect(listIssueRuns(db, issueID)).toHaveLength(1);
    if (takeover) {
      expect(provider.inputs).toHaveLength(0);
      expect(run).toMatchObject({ status: "in_progress", provider_session_id: "live-session", ended_at: "" });
      expect(listEventTypes(db, issueID)).not.toContain("issue.pi_acceptance_requested.v1");
    } else if (releaseAt === "run_preparation_busy") {
      expect(provider.inputs.map(input => input.issueId)).toEqual([issueID]);
      expect(run!.provider_session_id).not.toBe("");
      expect(listEventTypes(db, issueID).filter(type => type === "issue.execution_evidence_context.v1")).toHaveLength(1);
    } else {
      expect(provider.inputs).toHaveLength(0);
      expect(run!.status).toBe("failed");
      expect(run!.ended_at).not.toBe("");
      expect(listEventTypes(db, issueID)).toContain("issue.pi_acceptance_requested.v1");
    }
  } finally {
    log.mockRestore();
    writer.close();
  }
}, 15_000);

test("a preparation error closes the claimed Run and requests PI acceptance without dispatch", async () => {
  const db = await openFixtureDatabase();
  const provider = new ScriptedProvider();
  addProject(db, "demo", provider.id);
  const issueID = addIssue(db, "demo", "preparation failure");
  db.sqlite.exec(`create trigger reject_preparation_context before insert on issue_events
    when new.type='issue.execution_evidence_context.v1' and json_extract(new.payload,'$.phase')='start'
    begin select raise(abort, 'fixture preparation failed'); end`);
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    await runOnce(db, provider);
    const [run] = listIssueRuns(db, issueID);
    expect(run).toMatchObject({ status: "failed", error: "fixture preparation failed", provider_session_id: "" });
    expect(run!.ended_at).not.toBe("");
    expect(listEventTypes(db, issueID)).toContain("issue.pi_acceptance_requested.v1");
    expect(provider.inputs).toHaveLength(0);
    expect(log.mock.calls.map(([line]) => JSON.parse(String(line)))).toContainEqual(expect.objectContaining({
      issue_id: issueID, issue_run_id: run!.id, stage: "prepare_reserved_run"
    }));
  } finally { log.mockRestore(); }
});
