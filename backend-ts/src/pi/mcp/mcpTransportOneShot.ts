import { runStdioProcess, type StdioProcessResult } from "../../mcp/stdioProcess.ts";
import type { ToolResultError } from "../tools/toolProviderEnvelope.ts";
import { cleanString, isRecord } from "../../util/values.ts";
import { error, failed, resultFromRpcResult, safeMessage, truncate, type McpTransportInvokeRequest, type McpTransportInvokeResult } from "./mcpTransport.ts";

type JsonRpcMessage = {
  error?: { code?: unknown; data?: unknown; message?: unknown };
  id?: number | string;
  jsonrpc?: string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
};

const INITIALIZE_ID = 1;
const INVOKE_ID = 2;
const STDOUT_LIMIT = 64 * 1024;
const STDERR_LIMIT = 8 * 1024;

/** 旧的一次性 stdio 调用（启动→调用→退出），只给需要每次注入独立凭据的宿主内部调用（jev 收件箱预筛）。 */
export async function invokeMcpTransportOneShot(request: McpTransportInvokeRequest): Promise<McpTransportInvokeResult> {
  const started = performance.now();
  const transport = request.server.transport;
  if (!transport || transport.type !== "stdio") return failed(started, error("serverUnavailable", "MCP server transport is not configured"));
  const outcome = await runStdioProcess({
    beforeStart: request.beforeStart,
    command: transport.command, args: transport.args,
    cwd: transport.cwd,
    env: transportEnv(transport.env),
    input: requestPayload(request),
    stdoutLimit: STDOUT_LIMIT,
    stderrLimit: STDERR_LIMIT,
    timeoutMs: request.timeoutMs
  });
  const metadata = transportMetadata(request, outcome);
  if (timedOut(outcome.error)) {
    return failed(started, error("timeout", "MCP transport timed out", metadata.mcp_transport), metadata, "timeout");
  }
  if (outcome.error) {
    return failed(started, error("spawnError", safeMessage(outcome.error), metadata.mcp_transport), metadata);
  }
  if (outcome.status !== 0) {
    const resultError = error("serverUnavailable", "MCP server exited with a non-zero status", metadata.mcp_transport);
    return failed(started, resultError, metadata);
  }
  const response = invocationResponse(outcome.stdout);
  if ("error" in response) return failed(started, response.error, metadata);
  return resultFromRpcResult(request, response.result, metadata, started);
}

function requestPayload(request: McpTransportInvokeRequest): string {
  return [
    rpcRequest(INITIALIZE_ID, "initialize", initializeParams()),
    { jsonrpc: "2.0", method: "notifications/initialized", params: {} },
    rpcRequest(INVOKE_ID, methodName(request), invokeParams(request))
  ].map((message) => JSON.stringify(message)).join("\n") + "\n";
}

function rpcRequest(id: number, method: string, params: Record<string, unknown>): JsonRpcMessage {
  return { id, jsonrpc: "2.0", method, params };
}

function initializeParams(): Record<string, unknown> {
  return {
    capabilities: {},
    clientInfo: { name: "xuanwu", version: "0.0.0" },
    protocolVersion: "2024-11-05"
  };
}

function methodName(request: McpTransportInvokeRequest): string {
  return request.operation === "tool.call" ? "tools/call" : "resources/read";
}

function invokeParams(request: McpTransportInvokeRequest): Record<string, unknown> {
  if (request.operation === "tool.call") {
    return { arguments: request.input ?? {}, name: request.capability.name };
  }
  return { uri: request.capability.uri || request.capability.name };
}

function invocationResponse(stdout: string): { result: unknown } | { error: ToolResultError } {
  const messages = parseMessages(stdout);
  if ("error" in messages) return messages;
  const response = messages.items.find((message) => message.id === INVOKE_ID);
  if (!response) return { error: error("schemaMismatch", "MCP response did not include invocation result") };
  if (response.error) return { error: rpcError(response.error) };
  if (response.result === undefined) return { error: error("schemaMismatch", "MCP response result is missing") };
  return { result: response.result };
}

function parseMessages(stdout: string): { items: JsonRpcMessage[] } | { error: ToolResultError } {
  const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const items: JsonRpcMessage[] = [];
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as unknown;
      if (isRecord(parsed)) items.push(parsed as JsonRpcMessage);
    } catch {
      return { error: error("schemaMismatch", "MCP stdout was not valid JSON-RPC") };
    }
  }
  return { items };
}

function rpcError(value: { code?: unknown; data?: unknown; message?: unknown }): ToolResultError {
  return error("toolError", cleanString(value.message) || "MCP tool call failed", {
    mcp_code: value.code,
    ...(value.data === undefined ? {} : { data: value.data })
  });
}

function transportMetadata(
  request: McpTransportInvokeRequest,
  outcome: StdioProcessResult
): Record<string, unknown> {
  const transport = request.server.transport?.type === "stdio" ? request.server.transport : undefined;
  return {
    mcp_transport: {
      args: transport?.args ?? [],
      command: transport?.command ?? "",
      exit_code: outcome.status,
      signal: outcome.signal,
      stderr: truncate(cleanString(outcome.stderr), STDERR_LIMIT),
      stdout_bytes: cleanString(outcome.stdout).length,
      timeout_ms: request.timeoutMs,
      type: request.server.transport?.type ?? "unknown"
    }
  };
}

function transportEnv(env: Record<string, string> | undefined): Record<string, string | undefined> {
  return {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR,
    ...(env ?? {})
  };
}

function timedOut(value: unknown): boolean {
  return isRecord(value) && cleanString(value.code) === "ETIMEDOUT";
}
