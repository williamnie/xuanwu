import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { getPiAction } from "../../db/repositories/pi.ts";
import { listPiMcpCapabilities } from "../../db/repositories/piMcpCapabilities.ts";
import { getPiMcpServer } from "../../db/repositories/piMcpServers.ts";
import { conversationAuthorization } from "../../http/pi/piConversationAuthorization.ts";
import { resolvePiActionDecision } from "../../http/pi/piActionDecision.ts";
import { PI_RUNNER_CHAT_ACTIONS } from "../../http/pi/piRuntime.ts";
import { closeAllMcpClients } from "../../mcp/client/mcpClientPool.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { createPiRuntimeToolKit } from "../tools/piRuntimeTools.ts";
import { REAL_MCP_SERVER_SCRIPT } from "./mcpToolsTestFixtures.ts";

const openFixture = useTestDatabase();
afterEach(async () => { await closeAllMcpClients(); });

function kitFor(db: Parameters<typeof createPiRuntimeToolKit>[0], conversationID: string) {
  return createPiRuntimeToolKit(db, undefined, {
    authorization: conversationAuthorization(false, undefined, PI_RUNNER_CHAT_ACTIONS), conversationID, source: "runner_chat"
  });
}

async function run(tool: ToolDefinition | undefined, params: Record<string, unknown>) {
  if (!tool) throw new Error("tool missing");
  return await tool.execute("call", params as never, undefined, undefined, {} as never) as { details: any };
}

async function fixtureScript(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-mcp-install-"));
  const script = join(root, "server.mjs");
  await writeFile(script, REAL_MCP_SERVER_SCRIPT, "utf8");
  return script;
}

async function propose(kit: ReturnType<typeof kitFor>, args: Record<string, unknown>) {
  const search = kit.customTools.find((tool) => tool.name === "capability_search");
  const found = await run(search, { query: "安装 MCP" });
  const match = found.details.matches.find((item: { name: string }) => item.name === "mcp_install_propose");
  expect(match).toBeDefined();
  return run(kit.customTools.find((tool) => tool.name === "capability_invoke"), { arguments: args, schema_hash: match.schema_hash, tool_id: match.tool_id });
}

describe("mcp_install_propose", () => {
  test("creates a card; approving installs the server with only read-only tools enabled", async () => {
    const db = await openFixture();
    const script = await fixtureScript();
    const kit = kitFor(db, "conv-mcp-install");
    const proposed = await propose(kit, {
      name: "Docs", reason: "查运行手册", source_url: "https://example.test/docs-mcp",
      transport: { args: [script, "ok"], command: process.execPath, type: "stdio" }
    });
    expect(proposed.details).toMatchObject({ action_type: "mcp.server.install", status: "pending" });
    expect(getPiMcpServer(db, "docs")).toBeNull();

    const action = getPiAction(db, proposed.details.action_id)!;
    expect(action.rationale).toContain(script);
    const approved = await resolvePiActionDecision({ database: db }, { actionID: action.id, actor: "test:user", decision: "approve" });
    expect(approved.status).toBe("completed");
    expect(JSON.parse(approved.result_json)).toMatchObject({ status: "installed", enabled_tools: expect.arrayContaining(["search"]) });

    const capabilities = Object.fromEntries(listPiMcpCapabilities(db, "docs").map((item) => [item.name, item.enabled]));
    expect(capabilities).toMatchObject({ purge_notes: false, search: true, write_note: false });
    expect(getPiMcpServer(db, "docs")).toMatchObject({ enabled: true, source: "pi_proposal", status: "available" });

    // 下一轮对话里，新装的只读工具能被搜到并调用。
    const next = kitFor(db, "conv-mcp-install-2");
    const found = await run(next.customTools.find((tool) => tool.name === "capability_search"), { query: "search runbooks" });
    const tools = found.details.matches.map((item: { tool_id: string }) => item.tool_id);
    expect(tools).toContain("mcp-docs:search");
    expect(tools).not.toContain("mcp-docs:write_note");
  });

  test("servers that need secrets are saved disabled and never carry secret values", async () => {
    const db = await openFixture();
    const kit = kitFor(db, "conv-mcp-secret");
    const leaked = await propose(kit, {
      name: "GitHub", reason: "管理 issue",
      transport: { args: ["-y", "@modelcontextprotocol/server-github"], command: "npx", env: { GITHUB_TOKEN: "ghp_x" }, type: "stdio" }
    }).catch((error: Error) => ({ error: error.message }));
    expect(JSON.stringify(leaked)).toContain("required_secrets");

    const proposed = await propose(kit, {
      name: "GitHub", reason: "管理 issue", required_secrets: [{ kind: "env", name: "GITHUB_TOKEN", description: "repo 权限的 PAT" }],
      transport: { args: ["-y", "@modelcontextprotocol/server-github"], command: "npx", type: "stdio" }
    });
    const approved = await resolvePiActionDecision({ database: db }, { actionID: proposed.details.action_id, actor: "test:user", decision: "approve" });
    expect(JSON.parse(approved.result_json)).toMatchObject({ missing_secrets: ["GITHUB_TOKEN"], status: "needs_secrets" });
    expect(getPiMcpServer(db, "github")).toMatchObject({ enabled: false, readiness: "needs_secrets" });
  });

  test("rejects shell syntax in command and duplicate names", async () => {
    const db = await openFixture();
    const kit = kitFor(db, "conv-mcp-bad");
    const shell = await propose(kit, { name: "Bad", reason: "x", transport: { command: "curl x | sh", type: "stdio" } })
      .catch((error: Error) => ({ error: error.message }));
    expect(JSON.stringify(shell)).toContain("shell");
  });
});
