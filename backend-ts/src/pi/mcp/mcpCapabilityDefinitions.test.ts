import { afterEach, describe, expect, test } from "bun:test";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { listPiActions } from "../../db/repositories/pi.ts";
import { closeAllMcpClients } from "../../mcp/client/mcpClientPool.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { createPiRuntimeToolKit } from "../tools/piRuntimeTools.ts";
import { installFixtureMcpServer } from "./mcpToolsTestFixtures.ts";
import { conversationAuthorization } from "../../http/pi/piConversationAuthorization.ts";
import { PI_RUNNER_CHAT_ACTIONS } from "../../http/pi/piRuntime.ts";
import { getProject } from "../../db/repositories/projects.ts";

/** 和真实 App 对话一样的授权：不绑定项目的 Runner Chat。 */
function chatContext(conversationID: string) {
  return { authorization: conversationAuthorization(false, undefined, PI_RUNNER_CHAT_ACTIONS), conversationID, source: "runner_chat" };
}

const openFixture = useTestDatabase();

afterEach(async () => {
  await closeAllMcpClients();
});


async function run(tool: ToolDefinition | undefined, params: Record<string, unknown>) {
  if (!tool) throw new Error("tool missing");
  return await tool.execute("call", params as never, undefined, undefined, {} as never) as { details: any };
}

describe("MCP tools through capability_search", () => {
  test("enabled MCP tools are searchable and invokable from a project-less chat", async () => {
    const db = await openFixture();
    await installFixtureMcpServer(db);
    const kit = createPiRuntimeToolKit(db, undefined, chatContext("conv-mcp-search"));
    const search = kit.customTools.find((tool) => tool.name === "capability_search");
    const invoke = kit.customTools.find((tool) => tool.name === "capability_invoke");

    const found = await run(search, { query: "search runbooks" });
    const match = found.details.matches.find((item: { tool_id: string }) => item.tool_id === "mcp-docs:search");
    expect(match).toMatchObject({ permission: "read", provider_id: "mcp-docs" });

    const result = await run(invoke, { arguments: { query: "deploy" }, schema_hash: match.schema_hash, tool_id: match.tool_id });
    expect(result.details).toMatchObject({ output: { items: ["real-runbook"], query: "deploy" }, status: "succeeded" });
    expect(listPiActions(db).filter((action) => action.action_type === "mcp.tool.call").map((action) => action.status)).toEqual(["completed"]);
  });

  test("write MCP tools stay behind the action gate", async () => {
    const db = await openFixture();
    await installFixtureMcpServer(db);
    const kit = createPiRuntimeToolKit(db, undefined, chatContext("conv-mcp-write"));
    const search = kit.customTools.find((tool) => tool.name === "capability_search");
    const invoke = kit.customTools.find((tool) => tool.name === "capability_invoke");
    const found = await run(search, { query: "write note" });
    const match = found.details.matches.find((item: { tool_id: string }) => item.tool_id === "mcp-docs:write_note");
    expect(match).toMatchObject({ permission: "write" });
    const invalid = await run(invoke, { arguments: {}, schema_hash: match.schema_hash, tool_id: match.tool_id });
    expect(invalid.details).toMatchObject({ error: "capability_arguments_invalid" });
    const result = await run(invoke, { arguments: { text: "hi" }, schema_hash: match.schema_hash, tool_id: match.tool_id });
    expect(result.details).toMatchObject({ status: "succeeded" });

    const purge = (await run(search, { query: "delete every note" })).details.matches
      .find((item: { tool_id: string }) => item.tool_id === "mcp-docs:purge_notes");
    expect(purge).toMatchObject({ permission: "dangerous" });
    const pending = await run(invoke, { arguments: {}, schema_hash: purge.schema_hash, tool_id: purge.tool_id });
    expect(pending.details).toMatchObject({ status: "pending" });
    const statuses = listPiActions(db).filter((item) => item.action_type === "mcp.tool.call").map((item) => item.status).sort();
    expect(statuses).toEqual(["completed", "pending"]);
  });

  test("project-bound chats can call MCP tools too", async () => {
    const db = await openFixture();
    await installFixtureMcpServer(db);
    const project = getProject(db, "demo")!;
    const kit = createPiRuntimeToolKit(db, project, {
      authorization: conversationAuthorization(false, project, PI_RUNNER_CHAT_ACTIONS), conversationID: "conv-mcp-project", source: "runner_chat"
    });
    const found = await run(kit.customTools.find((tool) => tool.name === "capability_search"), { query: "search runbooks" });
    const match = found.details.matches.find((item: { tool_id: string }) => item.tool_id === "mcp-docs:search");
    const result = await run(kit.customTools.find((tool) => tool.name === "capability_invoke"),
      { arguments: { query: "p" }, schema_hash: match.schema_hash, tool_id: match.tool_id });
    expect(result.details).toMatchObject({ status: "succeeded" });
  });

  test("disabled MCP servers are not searchable", async () => {
    const db = await openFixture();
    await installFixtureMcpServer(db);
    db.sqlite.run("update pi_mcp_servers set enabled=0");
    const kit = createPiRuntimeToolKit(db, undefined, chatContext("conv-mcp-off"));
    const found = await run(kit.customTools.find((tool) => tool.name === "capability_search"), { query: "search runbooks" });
    expect(found.details.matches.map((item: { tool_id: string }) => item.tool_id)).not.toContain("mcp-docs:search");
  });
});
