import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../db/database.ts";
import { listPiActions, listPiMcpApprovalGrants } from "../db/repositories/pi.ts";
import { upsertPiMcpCapability } from "../db/repositories/piMcpCapabilities.ts";
import { patchPiMcpServer, upsertPiMcpServer, type PiMcpApprovalMode } from "../db/repositories/piMcpServers.ts";
import { getProject } from "../db/repositories/projects.ts";
import { resolvePiActionDecision } from "../http/pi/piActionDecision.ts";
import { createPiRunnerActions } from "../pi/runnerTools/runnerActions.ts";
import { useDatabaseCleanup } from "../testing/harness.ts";

const trackDatabase = useDatabaseCleanup();

const roots: string[] = [];

afterEach(async () => {
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

describe("MCP approval policy", () => {
  test("auto-runs ordinary writes, asks for every-write, and denies writes in read-only mode", async () => {
    const { db, project } = await fixture("medium");
    expect(await call(db, project)).toMatchObject({ status: "failed" });
    expect(latest(db)).toMatchObject({ gate_decision: "execute", status: "completed" });

    patchPiMcpServer(db, "fixture", { approval_mode: "every_write" });
    expect(await call(db, project)).toMatchObject({ decision: "ask", status: "pending" });
    expect(latest(db)).toMatchObject({ gate_decision: "ask", status: "pending" });

    patchPiMcpServer(db, "fixture", { approval_mode: "read_only" });
    expect(await call(db, project)).toMatchObject({ decision: "deny", status: "denied" });
    expect(latest(db)).toMatchObject({ gate_decision: "deny", status: "denied" });
  });

  test("approve-always creates an exact instance capability grant and executes the pending call", async () => {
    const { db, project } = await fixture("high");
    const pending = await call(db, project) as { action_id: string; status: string };
    expect(pending.status).toBe("pending");

    const completed = await resolvePiActionDecision({ database: db }, {
      actionID: pending.action_id,
      actor: "test:user",
      decision: "approve_always"
    });

    expect(completed.status).toBe("completed");
    expect(listPiMcpApprovalGrants(db)).toEqual([
      expect.objectContaining({ capability_id: "fixture:tool:write", granted_by: "test:user", project_id: "", revoked_at: "" })
    ]);
    expect(await call(db, project)).toMatchObject({ status: "failed" });
    expect(latest(db)).toMatchObject({ gate_decision: "execute", status: "completed" });
    // 实例级授权在不绑定项目的 App 对话里同样生效。
    expect(await chatCall(db)).toMatchObject({ status: "failed" });
    expect(latest(db)).toMatchObject({ gate_decision: "execute", status: "completed" });

    patchPiMcpServer(db, "fixture", { command: "/changed/mcp/server" });
    expect(await call(db, project)).toMatchObject({ decision: "ask", status: "pending" });
    expect(latest(db)).toMatchObject({ gate_decision: "ask", status: "pending" });
  });

  test("approve-always with scope_kind=project limits the grant to that project", async () => {
    const { db, project } = await fixture("high");
    const pending = await call(db, project) as { action_id: string };
    await resolvePiActionDecision({ database: db }, {
      actionID: pending.action_id, actor: "test:user", decision: "approve_always", scopeKind: "project"
    });
    expect(listPiMcpApprovalGrants(db)).toEqual([expect.objectContaining({ project_id: "demo" })]);
    expect(await call(db, project)).toMatchObject({ status: "failed" });
    expect(latest(db)).toMatchObject({ gate_decision: "execute" });
    expect(await chatCall(db)).toMatchObject({ status: "pending" });
  });

  test("project-less chat can approve-always into an instance grant", async () => {
    const { db } = await fixture("high");
    const pending = await chatCall(db) as { action_id: string; status: string };
    expect(pending.status).toBe("pending");
    const completed = await resolvePiActionDecision({ database: db }, { actionID: pending.action_id, actor: "test:user", decision: "approve_always" });
    expect(completed.status).toBe("completed");
    expect(await chatCall(db)).toMatchObject({ status: "failed" });
    expect(latest(db)).toMatchObject({ gate_decision: "execute", status: "completed" });
  });

  test("background turns ask every time, granted or not, and the card does not offer an always-allow that would do nothing", async () => {
    const { db } = await fixture("high");
    const offered = () => JSON.parse(listPiActions(db, {})[0]!.payload_json).always_allow_program;
    const asked = await chatCall(db) as { action_id: string };
    expect(offered()).toBe("Fixture / write");
    await resolvePiActionDecision({ database: db }, { actionID: asked.action_id, actor: "test:user", decision: "approve_always" });
    const background = createPiRunnerActions(db, { conversationID: "xuanwu-matter-1", source: "pi_main", authorization: { mode: "manual" } });
    expect(await background.callMcpTool({ capability_id: "fixture:tool:write", input: { value: 2 } })).toMatchObject({ decision: "ask", status: "pending" });
    db.sqlite.run("update pi_mcp_approval_grants set revoked_at = '2026-01-01T00:00:00Z'");
    expect(await background.callMcpTool({ capability_id: "fixture:tool:write", input: { value: 3 } })).toMatchObject({ decision: "ask", status: "pending" });
    expect(listPiActions(db, {}).filter((action) => action.status === "pending").map((action) => JSON.parse(action.payload_json).always_allow_program)).toEqual([undefined, undefined]);
  });
});

async function fixture(risk: "medium" | "high", mode: PiMcpApprovalMode = "dangerous_only") {
  const root = await mkdtemp(join(tmpdir(), "mcp-approval-policy-"));
  roots.push(root);
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  db.sqlite.run(
    `insert into projects (id, name, cwd, provider, provider_config_json, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?)`,
    ["demo", "demo", "/tmp/demo", "codex", "{}", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"]
  );
  upsertPiMcpServer(db, {
    approval_mode: mode,
    enabled: true,
    id: "fixture",
    name: "Fixture",
    readiness: "ready",
    status: "available"
  });
  upsertPiMcpCapability(db, {
    enabled: true,
    id: "fixture:tool:write",
    kind: "tool",
    name: "write",
    permission: "write",
    read_only: false,
    requires_confirmation: risk === "high",
    risk_level: risk,
    server_id: "fixture"
  });
  const project = getProject(db, "demo");
  if (!project) throw new Error("missing project");
  return { db, project };
}

function call(db: RunnerDatabase, project: NonNullable<ReturnType<typeof getProject>>) {
  return createPiRunnerActions(db, {
    authorization: {
      allowedMcpCapabilities: ["fixture:tool:write"],
      authorizedActions: [{ action_type: "mcp.tool.call", project_id: project.id }],
      mode: "delegated",
      scope: { project_id: project.id }
    },
    project
  }).callMcpTool({ capability_id: "fixture:tool:write", input: { value: 1 } });
}

function chatCall(db: RunnerDatabase) {
  return createPiRunnerActions(db, { conversationID: "conv-chat", source: "runner_chat" })
    .callMcpTool({ capability_id: "fixture:tool:write", input: { value: 1 } });
}

function latest(db: RunnerDatabase) {
  return db.sqlite.query<Record<string, unknown>, []>("select * from pi_actions order by rowid desc limit 1").get();
}
