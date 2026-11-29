import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import type { AssistantToolRegistrySnapshot } from "../tools/toolRegistrySnapshot.ts";
import type { AssistantTool } from "../tools/toolProviderEnvelope.ts";
import { cleanString } from "../../util/values.ts";
import { createPiMcpActions } from "./mcpActionTools.ts";
import { mcpToolResult } from "./mcpToolDefinitions.ts";

type McpCapabilityContext = Parameters<typeof createPiMcpActions>[1];

/**
 * 把每个已启用的 MCP 工具变成可执行定义，按 capability_search 的 tool_id（provider_id:name）索引。
 * 不进常驻工具列表：玄武用 capability_search 找到后经 capability_invoke 调用；
 * 执行仍走 mcp.tool.call 的 Action Gate、审批与审计。
 */
export function createMcpCapabilityDefinitions(
  db: RunnerDatabase,
  context: McpCapabilityContext,
  snapshot: AssistantToolRegistrySnapshot
): Map<string, ToolDefinition> {
  const enabledProviders = new Set(snapshot.providers
    .filter((provider) => provider.kind === "mcp" && provider.status === "enabled").map((provider) => provider.id));
  const actions = createPiMcpActions(db, context);
  const definitions = new Map<string, ToolDefinition>();
  for (const tool of snapshot.tools) {
    if (!isInvokableMcpTool(tool, enabledProviders)) continue;
    const capabilityID = cleanString(tool.metadata?.capability_id);
    definitions.set(`${tool.provider_id}:${tool.name}`, {
      description: tool.description,
      label: tool.name,
      name: tool.name,
      parameters: Type.Unsafe<Record<string, unknown>>(tool.input_schema),
      async execute(_toolCallID, params) {
        const input = params && typeof params === "object" && !Array.isArray(params) ? params as Record<string, unknown> : {};
        return mcpToolResult(await actions.callMcpTool({ capability_id: capabilityID, input }));
      }
    });
  }
  return definitions;
}

function isInvokableMcpTool(tool: AssistantTool, enabledProviders: Set<string>): boolean {
  if (!enabledProviders.has(tool.provider_id)) return false;
  if (tool.metadata?.connector !== "mcp" || tool.metadata?.optional_skill === "jev-assist") return false;
  return cleanString(tool.metadata?.capability_id).includes(":tool:");
}
