import { expect, test } from "bun:test";
import { insertProject, useTestDatabase } from "../testing/harness.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { getIssue, listIssueRuns } from "../db/repositories/issues.ts";
import { listIssueEvents, recordIssueEvent } from "../db/repositories/issueEvents.ts";
import type { ExecutorProvider } from "../providers/types.ts";
import { reconcileCurrentProviderTurn } from "./providerSessionReconciliation.ts";

// 构造数据：玄武重启断掉 agy 之后，用户在自己的终端里接着做完。
const open = useTestDatabase("agy-reconcile-");
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const tool = (id: string) => ({ id, type: "commandExecution", command: "swift test", aggregatedOutput: "ok", exitCode: 0, status: "completed" });
const said = (text: string) => ({ id: `a-${text}`, type: "agentMessage", text });
const FIRST = { id: "antigravity-turn-1", items: [tool("call-1")] };
const MANUAL = { id: "antigravity-turn-2", items: [tool("call-2"), said("已经做完，测试通过")] };

async function setup(): Promise<RunnerDatabase> {
  const db = await open();
  insertProject(db);
  db.sqlite.run("insert into issues (id, project_id, title, status, created_at, updated_at) values (7, 'demo', '调整压缩工具', 'in_progress', ?, ?)", [ago(200), ago(200)]);
  db.sqlite.run(`insert into issue_runs (id, issue_id, attempt, status, provider, provider_session_id, provider_turn_id, started_at)
    values ('issue-7-attempt-1', 7, 1, 'in_progress', 'antigravity', 's1', '', ?)`, [ago(200)]);
  recordIssueEvent(db, 7, "issue.log", { type: "tool", payload: { item_id: "call-1" } });
  db.sqlite.run("update issue_events set created_at=? where issue_id=7 and type='issue.log'", [ago(190)]);
  return db;
}
function provider(turns: unknown[], idleMinutes: number, isRunning = false): ExecutorProvider {
  return { id: "antigravity", capabilities: [], run: async () => { throw new Error("must not run"); },
    readSession: async () => ({ isRunning, updatedAt: Math.floor(Date.parse(ago(idleMinutes)) / 1000), turns }) };
}
const observe = (db: RunnerDatabase, p: ExecutorProvider) => reconcileCurrentProviderTurn({ database: db, issueID: 7, provider: p });

test("work finished by hand in the same session closes the run with that result", async () => {
  const db = await setup();
  expect(await observe(db, provider([FIRST, MANUAL], 20))).toBe("reconciled");
  const run = listIssueRuns(db, 7).at(-1)!;
  expect(run.ended_at).not.toBe("");
  expect(getIssue(db, 7)!.status).toBe("in_progress");
  const logs = listIssueEvents(db, 7, { limit: 100, types: ["issue.log"] }).map((event) => event.payload).join("\n");
  expect(logs).toContain("已经做完，测试通过");
  expect(logs.match(/call-1/g)).toHaveLength(1);
  expect(listIssueEvents(db, 7, { limit: 100, types: ["issue.provider_session_reconciled.v1"] })).toHaveLength(1);
});

test("leaves the run open while someone is still working, and lets recovery resume an abandoned one", async () => {
  const db = await setup();
  expect(await observe(db, provider([FIRST, MANUAL], 1))).toBe("active");
  expect(await observe(db, provider([FIRST, { id: "t2", items: [tool("call-2")] }], 10))).toBe("active");
  expect(await observe(db, provider([FIRST, MANUAL], 20, true))).toBe("active");
  expect(await observe(db, provider([FIRST, { id: "t2", items: [tool("call-2")] }], 60))).toBe("interrupted");
  // 断掉之后没人碰过：哪怕最后是一段文字，也不当作做完。
  expect(await observe(db, provider([{ id: "t1", items: [tool("call-1"), said("我先看看")] }], 190))).toBe("interrupted");
  expect(listIssueRuns(db, 7).at(-1)!.ended_at).toBe("");
});
