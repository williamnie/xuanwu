import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import {
  closeAllMcpClients,
  closeMcpClient,
  liveMcpClients,
  McpClientError,
  mcpCallTool,
  mcpListCapabilities,
  type McpConnectionConfig
} from "./mcpClientPool.ts";

const PID_SERVER = `
import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const message = JSON.parse(line);
  if (message.id === undefined) continue;
  if (message.method === "initialize") send(message.id, { protocolVersion: "2025-06-18", serverInfo: { name: "pid", version: "1" }, capabilities: { tools: {} } });
  else if (message.method === "tools/list") send(message.id, { tools: [{ name: "pid", inputSchema: { type: "object" } }] });
  else if (message.method === "tools/call") send(message.id, { content: [{ type: "text", text: JSON.stringify({ pid: process.pid, env: process.env.FIXTURE_FLAG || "" }) }] });
}
function send(id, result) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n"); }
`;

// 同一 Bun 进程中，其他测试文件可能已经打开了 MCP 连接。
beforeAll(async () => {
  await closeAllMcpClients();
});

afterEach(async () => {
  await closeAllMcpClients();
});

async function pidScript(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-mcp-pool-"));
  const script = join(root, "pid-server.mjs");
  await writeFile(script, PID_SERVER, "utf8");
  return script;
}

function textJSON(result: unknown): Record<string, unknown> {
  const content = (result as { content: { text: string }[] }).content;
  return JSON.parse(content[0]!.text) as Record<string, unknown>;
}

describe("MCP client pool", () => {
  test("reuses one stdio process across calls and reconnects when config changes", async () => {
    const script = await pidScript();
    const config: McpConnectionConfig = { args: [script], command: process.execPath, id: "pid", type: "stdio" };
    const first = textJSON(await mcpCallTool(config, "pid", {}, 5000));
    const second = textJSON(await mcpCallTool(config, "pid", {}, 5000));
    expect(second.pid).toBe(first.pid);
    expect(liveMcpClients().map((item) => item.server_id)).toEqual(["pid"]);

    const changed = textJSON(await mcpCallTool({ ...config, env: { FIXTURE_FLAG: "on" } }, "pid", {}, 5000));
    expect(changed.pid).not.toBe(first.pid);
    expect(changed.env).toBe("on");

    await closeMcpClient("pid");
    expect(liveMcpClients()).toEqual([]);
    const restarted = textJSON(await mcpCallTool(config, "pid", {}, 5000));
    expect(restarted.pid).not.toBe(changed.pid);
  });

  test("reports a missing stdio command as a spawn error", async () => {
    const config: McpConnectionConfig = { args: [], command: "/nonexistent/xuanwu-mcp-binary", id: "missing", type: "stdio" };
    const error = await mcpCallTool(config, "x", {}, 2000).catch((caught) => caught);
    expect(error).toBeInstanceOf(McpClientError);
    expect((error as McpClientError).kind).toBe("spawn");
  });

  test("talks to a streamable HTTP server with header auth and reports 401 as auth_required", async () => {
    const http = startHttpServer("Bearer good-token");
    try {
      const config: McpConnectionConfig = { headers: { Authorization: "Bearer good-token" }, id: "remote", type: "http", url: http.url };
      const listed = await mcpListCapabilities(config, 5000);
      expect(listed.tools.map((tool) => tool.name)).toEqual(["add"]);
      expect(listed.serverInfo).toMatchObject({ name: "fixture-http" });
      const sum = await mcpCallTool(config, "add", { a: 2, b: 3 }, 5000);
      expect((sum as { content: { text: string }[] }).content[0]!.text).toBe("5");

      const denied = await mcpListCapabilities({ ...config, headers: { Authorization: "Bearer wrong" }, id: "remote-denied", type: "streamable_http" }, 5000)
        .catch((caught) => caught);
      expect(denied).toBeInstanceOf(McpClientError);
      expect((denied as McpClientError).kind).toBe("auth_required");
    } finally {
      http.stop();
    }
  });
});

function startHttpServer(expectedAuthorization: string): { stop: () => void; url: string } {
  const sessions = new Map<string, WebStandardStreamableHTTPServerTransport>();
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (request.headers.get("authorization") !== expectedAuthorization) {
        return new Response("unauthorized", { status: 401 });
      }
      const sessionID = request.headers.get("mcp-session-id") ?? "";
      let transport = sessions.get(sessionID);
      if (!transport) {
        transport = new WebStandardStreamableHTTPServerTransport({
          onsessioninitialized: (id) => { sessions.set(id, transport!); },
          sessionIdGenerator: () => crypto.randomUUID()
        });
        const mcp = new McpServer({ name: "fixture-http", version: "1.0.0" });
        mcp.registerTool("add", { description: "Add two numbers", inputSchema: { a: z.number(), b: z.number() } },
          async ({ a, b }) => ({ content: [{ text: String(a + b), type: "text" }] }));
        await mcp.connect(transport);
      }
      return transport.handleRequest(request);
    }
  });
  return { stop: () => server.stop(true), url: `http://127.0.0.1:${server.port}/mcp` };
}
