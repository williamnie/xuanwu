import { expect, test } from "bun:test";
import { createTestFixture } from "./runApi.testFixture.ts";
import { getRun } from "../../db/repositories/runs.ts";
import { upsertAgentTurn } from "../../db/repositories/agentTurns.ts";
import type { RunID } from "../../domain/run/contracts.ts";
import { createRouter } from "../router.ts";
import { registerRunRoutes } from "./runApi.ts";
import type { ExecutorProvider } from "../../providers/types.ts";
import { NodeHub } from "../../nodes/hub.ts";
import { nodeExecutionHandlers } from "../../nodes/nodeExecutor.ts";
const f = createTestFixture();
async function setup(nodeId = "", hub?: NodeHub) {
  const database = await f.openFixtureDatabase(); f.insertProject(database, "p");
  const issue = f.insertIssue(database, "p", "detail", "in_progress");
  const id = f.insertRun(database, issue, "done", { startedAt: f.timestamp(0), sessionID: "s" }) as RunID;
  const run = getRun(database, id)!;
  upsertAgentTurn(database, { id: "codex:s:t", origin: "core_run", run_id: run.legacy.id, attempt_id: run.attempts[0]!.id,
    issue_id: issue, provider: "codex", session_id: "s", turn_id: "t", node_id: nodeId, cwd: "/tmp", branch: "",
    status: "completed", started_at: f.timestamp(0), ended_at: f.timestamp(1), duration_ms: 1000,
    user_text: "prompt", final_message: "summary", commands_json: "[]", files_changed_json: "[]", usage_json: "{}", error: "" });
  const items = [{ type: "agentMessage", text: "full process" }, { type: "commandExecution", aggregatedOutput: "complete output" }];
  const provider = { listSessionTurns: async () => ({ data: [{ id: "t", items }] }) } as unknown as ExecutorProvider;
  const router = createRouter(); registerRunRoutes(router, { database, providers: { codex: provider }, nodeHub: hub });
  const read = (turn = "t") => router.handle(new Request(`http://test/api/runs/${encodeURIComponent(id)}/turns/${turn}/detail`));
  return { read, provider, items, database };
}
test("web detail reads local native items and rejects unrelated turns", async () => {
  const f = await setup(); const response = await f.read();
  expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ available: true, items: f.items });
  expect((await f.read("other")).status).toBe(404);
});
test("offline node keeps summary and reports its machine", async () => {
  const f = await setup("fixture-node", new NodeHub());
  expect(await (await f.read()).json()).toMatchObject({ available: false, reason: "node_offline", message: "完整过程在 fixture-node 上，现在读不到：节点离线" });
});
test("node fixture reads on node and old node reports upgrade reason", async () => {
  const hub = new NodeHub(); const f = await setup("node", hub);
  const handler = nodeExecutionHandlers(() => ({ codex: f.provider }))["sessions.turnDetail"]!;
  let old = false;
  hub.isOnline = () => true;
  hub.request = async (_node, _method, params) => { if (old) throw new Error("unknown method"); return handler(params, {} as never); };
  expect(await (await f.read()).json()).toMatchObject({ available: true, items: f.items });
  old = true;
  expect(await (await f.read()).json()).toMatchObject({ available: false, reason: "node_upgrade_required" });
});

test("App detail uses the same reader and enforces Run access", async () => {
  const { registerAppRunRoutes } = await import("../app/appRunApi.ts");
  const { rememberAppRun } = await import("../../app/appRunAccess.ts");
  const { checkAppContract } = await import("../../app/appContract.ts");
  const { readFileSync } = await import("node:fs");
  expect(checkAppContract("app.run_turn_detail.v1", JSON.parse(readFileSync(new URL("../../../../mobile/contract/fixtures/run_turn_detail.json", import.meta.url), "utf8")))).toEqual([]);
  const f = await setup();
  const row = f.database.sqlite.query<{id:string}, []>("select id from issue_runs limit 1").get()!;
  const id = `xw:run:issue_runs:${row.id}`;
  rememberAppRun(f.database, id);
  const router = createRouter();
  registerAppRunRoutes(router, { database: f.database, providers: { codex: f.provider } }, {} as never);
  const read = () => router.handle(new Request(`http://test/api/app/runs/${encodeURIComponent(id)}/turns/t/detail`));
  expect(await (await read()).json()).toMatchObject({ available: true, items: f.items });
  f.database.sqlite.run("delete from app_run_access");
  expect((await read()).status).toBe(404);
});
