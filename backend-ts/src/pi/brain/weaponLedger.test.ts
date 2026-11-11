// R6.2：技能和 MCP 的使用记录。全部为构造数据。
import { expect, test } from "bun:test";
import { upsertPiMcpCapability } from "../../db/repositories/piMcpCapabilities.ts";
import { upsertPiMcpServer } from "../../db/repositories/piMcpServers.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { recordToolCallAuditEvent } from "../actions/toolCallAudit.ts";
import { createPiRunnerActions } from "../runnerTools/runnerActions.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { listBrainEvents } from "./brainLedger.ts";

const openDatabase = useTestDatabase("xuanwu-weapon-ledger-");
const audit = (toolName: string, args: unknown, status: "succeeded" | "failed" = "succeeded") =>
  ({ args, durationMs: 1, status, toolCallID: crypto.randomUUID(), toolName });

test("skill_use 每次调用记一行（含失败），其他工具不记，参数不进账本", async () => {
  const db = await openDatabase();
  recordToolCallAuditEvent(db, { conversationID: "c1", projectID: "p1" }, audit("skill_use", { id: "playwright", file: "SECRET.md" }));
  recordToolCallAuditEvent(db, { conversationID: "c1" }, audit("skill_use", { id: "google-sheets" }, "failed"));
  recordToolCallAuditEvent(db, { conversationID: "c1" }, audit("issue_list", {}));
  const events = listBrainEvents(db, { origin: "weapon" }).reverse();
  expect(events.map((event) => [event.kind, event.subject_ref, event.title, event.project_id])).toEqual([
    ["skill_used", "skill:playwright", "用了技能 playwright", "p1"],
    ["skill_used", "skill:google-sheets", "用了技能 google-sheets（失败）", ""]
  ]);
  expect(JSON.stringify(events)).not.toContain("SECRET");
});

test("真正执行一次 MCP 调用记一行", async () => {
  const db = await openDatabase();
  db.sqlite.run(`insert into projects (id, name, cwd, provider, provider_config_json, created_at, updated_at)
    values ('demo', 'demo', '/tmp/demo', 'codex', '{}', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`);
  upsertPiMcpServer(db, { approval_mode: "dangerous_only", enabled: true, id: "fixture", name: "Fixture", readiness: "ready", status: "available" });
  upsertPiMcpCapability(db, { enabled: true, id: "fixture:tool:write", kind: "tool", name: "write", permission: "write", read_only: false,
    requires_confirmation: false, risk_level: "medium", server_id: "fixture" } as never);
  const project = getProject(db, "demo")!;
  await createPiRunnerActions(db, {
    authorization: { allowedMcpCapabilities: ["fixture:tool:write"], authorizedActions: [{ action_type: "mcp.tool.call", project_id: project.id }],
      mode: "delegated", scope: { project_id: project.id } },
    project
  }).callMcpTool({ capability_id: "fixture:tool:write", input: { value: 1 } });
  expect(listBrainEvents(db, { origin: "weapon" }).map((event) => [event.kind, event.subject_ref]))
    .toEqual([["mcp_used", "mcp:fixture/write"]]);
});
