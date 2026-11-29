import type { McpCapability, McpServerRegistry } from "../../mcp/registry.ts";
import type { ToolResult, ToolResultError } from "../tools/toolProviderEnvelope.ts";
import { cleanString, isRecord, objectValue } from "../../util/values.ts";
import { McpClientError, mcpCallTool, mcpReadResource } from "../../mcp/client/mcpClientPool.ts";
import { connectionConfigFromRegistry } from "../../mcp/client/connectionConfig.ts";

export const MCP_TRANSPORT_ERROR_CODES = {
  schemaMismatch: "mcp_schema_mismatch",
  serverUnavailable: "mcp_server_unavailable",
  spawnError: "mcp_spawn_error",
  timeout: "mcp_timeout",
  toolError: "mcp_tool_error"
} as const;

type McpTransportOperation = "resource.read" | "tool.call";
export type McpTransportInvokeRequest = {
  beforeStart?: () => boolean;
  capability: McpCapability;
  input?: Record<string, unknown>;
  operation: McpTransportOperation;
  server: McpServerRegistry;
  timeoutMs: number;
};
export type McpTransportInvokeResult = Pick<ToolResult, "error" | "metadata" | "output" | "status"> & {
  durationMs: number;
};

const OUTPUT_TEXT_LIMIT = 256 * 1024;

/** 常驻连接：同一 server 复用一个 MCP 会话（stdio / streamable HTTP / SSE）。 */
export async function invokeMcpTransport(request: McpTransportInvokeRequest): Promise<McpTransportInvokeResult> {
  const started = performance.now();
  const config = connectionConfigFromRegistry(request.server);
  if (!config) return failed(started, error("serverUnavailable", "MCP server transport is not configured"));
  request = { ...request, timeoutMs: clampTimeout(request.timeoutMs) };
  const metadata = { mcp_transport: { timeout_ms: request.timeoutMs, type: config.type,
    ...(config.type === "stdio" ? { args: config.args, command: config.command } : { url: redactedURL(config.url) }) } };
  try {
    if (request.beforeStart && !request.beforeStart()) {
      return failed(started, error("spawnError", "MCP process was disabled before start", metadata.mcp_transport), metadata);
    }
  } catch {
    return failed(started, error("spawnError", "MCP process preflight failed", metadata.mcp_transport), metadata);
  }
  try {
    const result = request.operation === "tool.call"
      ? await mcpCallTool(config, request.capability.name, request.input ?? {}, request.timeoutMs)
      : await mcpReadResource(config, request.capability.uri || request.capability.name, request.timeoutMs);
    return resultFromRpcResult(request, boundOutput(result), metadata, started);
  } catch (caught) {
    return clientFailure(started, caught, metadata);
  }
}

function clientFailure(started: number, caught: unknown, metadata: { mcp_transport: Record<string, unknown> }): McpTransportInvokeResult {
  const clientError = caught instanceof McpClientError ? caught : new McpClientError("unavailable", safeMessage(caught));
  const details = { ...metadata.mcp_transport, ...clientError.details };
  const withStderr = clientError.details.stderr ? { mcp_transport: { ...metadata.mcp_transport, stderr: clientError.details.stderr } } : metadata;
  if (clientError.kind === "timeout") return failed(started, error("timeout", "MCP transport timed out", details), withStderr, "timeout");
  if (clientError.kind === "spawn") return failed(started, error("spawnError", clientError.message, details), withStderr);
  if (clientError.kind === "schema") return failed(started, error("schemaMismatch", clientError.message, details), withStderr);
  if (clientError.kind === "auth_required") {
    return failed(started, { code: "mcp_auth_required", details, message: "MCP server requires authorization; reconnect it in MCP settings" }, withStderr);
  }
  if (clientError.kind === "rpc") {
    const { stderr: _stderr, ...rest } = clientError.details;
    return failed(started, error("toolError", clientError.message, rest), withStderr);
  }
  return failed(started, error("serverUnavailable", clientError.message, details), withStderr);
}

function boundOutput(result: unknown): unknown {
  const object = objectValue(result);
  const bound = (items: unknown) => Array.isArray(items) ? items.map((item) => {
    const entry = objectValue(item);
    return typeof entry.text === "string" && entry.text.length > OUTPUT_TEXT_LIMIT
      ? { ...entry, text: `${entry.text.slice(0, OUTPUT_TEXT_LIMIT)}…[truncated ${entry.text.length - OUTPUT_TEXT_LIMIT} chars]` }
      : typeof entry.blob === "string" && entry.blob.length > OUTPUT_TEXT_LIMIT ? { ...entry, blob: "[omitted large binary]" } : item;
  }) : items;
  return { ...object, ...(object.content ? { content: bound(object.content) } : {}), ...(object.contents ? { contents: bound(object.contents) } : {}) };
}

function clampTimeout(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.min(Math.round(value), 600_000) : 60_000;
}

function redactedURL(value: string): string {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = url.search ? "?[redacted]" : "";
    return url.toString();
  } catch {
    return "[invalid url]";
  }
}

export function resultFromRpcResult(
  request: McpTransportInvokeRequest,
  result: unknown,
  metadata: Record<string, unknown>,
  started: number
): McpTransportInvokeResult {
  if (request.operation === "tool.call") return toolResult(result, metadata, started);
  return resourceResult(result, metadata, started);
}

function toolResult(result: unknown, metadata: Record<string, unknown>, started: number): McpTransportInvokeResult {
  const object = objectValue(result);
  const content = Array.isArray(object.content) ? object.content : [];
  if (object.isError === true) {
    return failed(started, error("toolError", contentText(content) || "MCP tool call failed"), metadata);
  }
  if (object.structuredContent !== undefined) return succeeded(started, object.structuredContent, metadata);
  if (content.length === 0) {
    return failed(started, error("schemaMismatch", "MCP tool result content is missing"), metadata);
  }
  return succeeded(started, contentOutput(content), metadata);
}

function resourceResult(result: unknown, metadata: Record<string, unknown>, started: number): McpTransportInvokeResult {
  const object = objectValue(result);
  const contents = Array.isArray(object.contents) ? object.contents.map(resourceContent) : [];
  if (contents.length === 0) {
    return failed(started, error("schemaMismatch", "MCP resource result contents are missing"), metadata);
  }
  return succeeded(started, { content: firstResourceText(contents), contents }, metadata);
}

function contentOutput(content: unknown[]): unknown {
  if (content.length !== 1) return content;
  const item = objectValue(content[0]);
  if (cleanString(item.type) === "text" && typeof item.text === "string") return jsonOrText(item.text);
  return content[0];
}

function resourceContent(value: unknown): Record<string, unknown> {
  const item = objectValue(value);
  return {
    ...(item.blob === undefined ? {} : { blob: item.blob }),
    ...(item.mimeType === undefined ? {} : { mimeType: item.mimeType }),
    ...(item.text === undefined ? {} : { text: item.text }),
    uri: cleanString(item.uri)
  };
}

function firstResourceText(contents: Record<string, unknown>[]): unknown {
  const first = contents.find((item) => typeof item.text === "string");
  return first?.text ?? null;
}

function contentText(content: unknown[]): string {
  return content.map((item) => cleanString(objectValue(item).text)).filter(Boolean).join("\n");
}

function succeeded(started: number, output: unknown, metadata: Record<string, unknown>): McpTransportInvokeResult {
  return { durationMs: duration(started), metadata, output, status: "succeeded" };
}

export function failed(
  started: number,
  resultError: ToolResultError,
  metadata?: Record<string, unknown>,
  status: "failed" | "timeout" = "failed"
): McpTransportInvokeResult {
  return { durationMs: duration(started), error: resultError, ...(metadata ? { metadata } : {}), status };
}

export function error(code: keyof typeof MCP_TRANSPORT_ERROR_CODES, message: string, details?: unknown): ToolResultError {
  return { code: MCP_TRANSPORT_ERROR_CODES[code], message, ...(details === undefined ? {} : { details }) };
}

export function safeMessage(value: unknown): string {
  return value instanceof Error ? value.message : cleanString(value) || "MCP transport failed";
}

function jsonOrText(value: string): unknown {
  try { return JSON.parse(value) as unknown; } catch { return value; }
}

function duration(started: number): number {
  return Math.max(0, Math.round(performance.now() - started));
}

export function truncate(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit)}…`;
}
