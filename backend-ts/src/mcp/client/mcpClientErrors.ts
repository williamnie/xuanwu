import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";

/** 把 SDK / 传输层的各种异常归成几类，方便上层映射成 mcp_timeout、mcp_spawn_error 等稳定错误码。 */

export type McpClientErrorKind = "auth_required" | "schema" | "spawn" | "timeout" | "rpc" | "unavailable";

export class McpClientError extends Error {
  constructor(readonly kind: McpClientErrorKind, message: string, readonly details: Record<string, unknown> = {}) {
    super(message);
    this.name = "McpClientError";
  }
}

type ErrorContext = { closed: boolean; stderr: string };

export function normalizeError(error: unknown, entry: ErrorContext): McpClientError {
  if (error instanceof McpClientError) return error;
  const details = entry.stderr ? { stderr: entry.stderr.slice(-4096) } : {};
  if (error instanceof McpError) {
    if (error.code === ErrorCode.RequestTimeout) return new McpClientError("timeout", "MCP request timed out", details);
    if (error.code === ErrorCode.ConnectionClosed && entry.closed) return new McpClientError("unavailable", "MCP connection closed", details);
    return new McpClientError("rpc", rpcMessage(error), { ...details, mcp_code: error.code, ...(error.data === undefined ? {} : { data: error.data }) });
  }
  if (isAuthError(error)) return new McpClientError("auth_required", "MCP server requires authorization", details);
  if (isSchemaError(error)) return new McpClientError("schema", "MCP response did not match the protocol schema", details);
  return new McpClientError("unavailable", errorText(error), details);
}

function isSchemaError(error: unknown): boolean {
  return error instanceof Error && (error.name === "ZodError" || Array.isArray((error as { issues?: unknown }).issues));
}

export function normalizeConnectError(error: unknown, config: { type: string }, entry: ErrorContext): McpClientError {
  if (error instanceof McpClientError) return error;
  const details = entry.stderr ? { stderr: entry.stderr.slice(-4096) } : {};
  if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) {
    return new McpClientError("timeout", "MCP server did not finish initialize in time", details);
  }
  if (isAuthError(error)) return new McpClientError("auth_required", "MCP server requires authorization", details);
  const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : "";
  if (config.type === "stdio" && /^E[A-Z]+$/.test(code)) return new McpClientError("spawn", errorText(error), { ...details, code });
  if (config.type === "stdio" && entry.stderr === "" && /spawn|ENOENT|EACCES/.test(errorText(error))) {
    return new McpClientError("spawn", errorText(error), details);
  }
  return new McpClientError("unavailable", errorText(error), details);
}

export function isAuthError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "UnauthorizedError" || /\b401\b|unauthorized/i.test(error.message);
}

function rpcMessage(error: McpError): string {
  // McpError 会把 "MCP error <code>: " 前缀拼进 message。
  return error.message.replace(/^MCP error -?\d+:\s*/, "") || "MCP request failed";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error || "MCP connection failed");
}
