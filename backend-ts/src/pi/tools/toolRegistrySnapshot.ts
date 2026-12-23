import type { RunnerDatabase } from "../../db/database.ts";
import {
  listStoredAssistantTools,
  listStoredToolProviders
} from "../../db/repositories/toolRegistry.ts";
import { listBuiltinAssistantTools, listBuiltinToolProviders } from "./builtinToolRegistry.ts";
import { loadCliConnectorRegistry } from "../intake/cliConnectorProvider.ts";
import { listHttpAssistantTools, listHttpToolProviders } from "./httpToolProvider.ts";
import { loadMcpToolProviderRegistry } from "../mcp/mcpToolProvider.ts";
import { assistantToolKey, type AssistantTool, type ToolProvider } from "./toolProviderEnvelope.ts";

export type AssistantToolRegistrySnapshot = {
  providers: ToolProvider[];
  tools: AssistantTool[];
};

type AssistantToolRegistrySnapshotOptions = {
  /** 这段会话实际造出来的内置工具；不给时用主人对话的全集。 */
  builtinTools?: AssistantTool[];
  cliConnectorDirs?: string[];
  env?: Record<string, string | undefined>;
};

export function loadAssistantToolRegistrySnapshot(
  db: RunnerDatabase,
  options: AssistantToolRegistrySnapshotOptions = {}
): AssistantToolRegistrySnapshot {
  const cli = loadCliConnectorRegistry({ env: options.env, manifestDirs: options.cliConnectorDirs ?? [] });
  const mcp = loadMcpToolProviderRegistry({ database: db, registryJson: options.env?.XUANWU_MCP_REGISTRY_JSON });
  return {
    providers: mergeProviders([
      ...listBuiltinToolProviders(), ...listHttpToolProviders(), ...listStoredToolProviders(db), ...cli.providers, ...mcp.providers
    ]),
    tools: mergeTools([
      ...(options.builtinTools ?? listBuiltinAssistantTools()), ...listHttpAssistantTools(), ...listStoredAssistantTools(db), ...cli.tools, ...mcp.tools
    ])
  };
}

function mergeProviders(providers: ToolProvider[]): ToolProvider[] {
  return [...new Map(providers.map((provider) => [provider.id, provider])).values()]
    .sort((left, right) => left.id.localeCompare(right.id));
}

function mergeTools(tools: AssistantTool[]): AssistantTool[] {
  return [...new Map(tools.map((tool) => [assistantToolKey(tool), tool])).values()]
    .sort((left, right) => assistantToolKey(left).localeCompare(assistantToolKey(right)));
}
