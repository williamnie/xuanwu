import type { PiMcpCapabilityInput } from "../../db/repositories/piMcpCapabilities.ts";
import type { PiMcpServer } from "../../db/repositories/piMcpServers.ts";
import { arrayValue, cleanString, objectValue } from "../../util/values.ts";
import { closeMcpClient, McpClientError, mcpListCapabilities } from "../client/mcpClientPool.ts";
import { connectionConfigFromStored } from "../client/connectionConfig.ts";

type McpIntrospectionResult = {
  capabilities: PiMcpCapabilityInput[];
  diagnostics: { code: string; message: string; severity: "warning" | "error"; details?: unknown }[];
  instructions?: string;
  readiness: string;
  serverInfo?: Record<string, unknown>;
  status: string;
};

const DEFAULT_TOOL_TIMEOUT_MS = 60_000;

function introspectionTimeoutMs(): number {
  const value = Number.parseInt(process.env.XUANWU_MCP_INTROSPECT_TIMEOUT_MS ?? "", 10);
  return Number.isSafeInteger(value) && value > 0 ? value : 30_000;
}

export async function introspectMcpServer(server: PiMcpServer): Promise<McpIntrospectionResult> {
  const config = connectionConfigFromStored(server);
  if (!config) {
    return server.transport_type === "stdio"
      ? failed("mcp_stdio_command_missing", "stdio MCP server command is missing")
      : failed("mcp_url_missing", "MCP server URL is missing");
  }
  // 重新读取工具清单时用新连接，避免拿到旧进程的缓存。
  await closeMcpClient(server.id);
  try {
    const listed = await mcpListCapabilities(config, introspectionTimeoutMs());
    return {
      capabilities: [...toolCapabilities(server, { tools: listed.tools }), ...resourceCapabilities(server, { resources: listed.resources })],
      diagnostics: [],
      ...(listed.instructions ? { instructions: listed.instructions } : {}),
      readiness: "ready",
      serverInfo: listed.serverInfo,
      status: "available"
    };
  } catch (error) {
    const clientError = error instanceof McpClientError ? error : new McpClientError("unavailable", safeMessage(error));
    const details = clientError.details.stderr ? { stderr: truncate(clientError.details.stderr) } : undefined;
    if (clientError.kind === "timeout") return failed("mcp_introspection_timeout", "MCP introspection timed out", details);
    if (clientError.kind === "spawn") return failed("mcp_introspection_spawn_error", clientError.message, details);
    if (clientError.kind === "auth_required") {
      return { ...failed("mcp_auth_required", "MCP server requires authorization", details), readiness: "auth_required" };
    }
    if (clientError.kind === "schema") return failed("mcp_introspection_schema_mismatch", clientError.message, details);
    if (clientError.kind === "rpc") return failed("mcp_introspection_rpc_error", clientError.message, details);
    return failed("mcp_introspection_unavailable", clientError.message, details);
  }
}

function toolCapabilities(server: PiMcpServer, result: unknown): PiMcpCapabilityInput[] {
  return arrayValue(objectValue(result).tools).map((item) => toolCapability(server, objectValue(item))).filter(Boolean) as PiMcpCapabilityInput[];
}

function resourceCapabilities(server: PiMcpServer, result: unknown): PiMcpCapabilityInput[] {
  return arrayValue(objectValue(result).resources).map((item) => resourceCapability(server, objectValue(item))).filter(Boolean) as PiMcpCapabilityInput[];
}

function toolCapability(server: PiMcpServer, raw: Record<string, unknown>): PiMcpCapabilityInput | null {
  const name = cleanString(raw.name);
  if (!name) return null;
  const annotations = objectValue(raw.annotations);
  const readOnly = annotations.readOnlyHint === true;
  const highRisk = annotations.destructiveHint === true || annotations.openWorldHint === true;
  return { description: cleanString(raw.description), input_schema: schema(raw.inputSchema ?? raw.input_schema), kind: "tool",
    metadata: { annotations }, name, output_schema: schema(raw.outputSchema ?? raw.output_schema),
    permission: readOnly ? "read" : "write", read_only: readOnly,
    requires_confirmation: highRisk, risk_level: readOnly ? "low" : highRisk ? "high" : "medium",
    server_id: server.id, source_path: server.source_path,
    timeout_ms: DEFAULT_TOOL_TIMEOUT_MS };
}

function resourceCapability(server: PiMcpServer, raw: Record<string, unknown>): PiMcpCapabilityInput | null {
  const name = cleanString(raw.name || raw.uri);
  const uri = cleanString(raw.uri);
  if (!name && !uri) return null;
  return { description: cleanString(raw.description), kind: "resource", name: name || uri, permission: "read",
    read_only: true, requires_confirmation: false, risk_level: "low", server_id: server.id,
    source_path: server.source_path, timeout_ms: DEFAULT_TOOL_TIMEOUT_MS, uri };
}






function failed(code: string, message: string, details?: unknown): McpIntrospectionResult {
  return { capabilities: [], diagnostics: [{ code, details, message, severity: "warning" }], readiness: code.includes("unsupported") ? "unsupported" : "failed", status: "failed" };
}


function schema(value: unknown): Record<string, unknown> {
  const object = objectValue(value);
  return Object.keys(object).length ? object : { type: "object" };
}


function safeMessage(value: unknown): string {
  return value instanceof Error ? value.message : "MCP introspection failed";
}

function truncate(value: unknown): string {
  const text = cleanString(value);
  return text.length > 4096 ? `${text.slice(0, 4096)}…` : text;
}
