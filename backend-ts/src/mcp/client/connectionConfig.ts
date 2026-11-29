import type { PiMcpServer } from "../../db/repositories/piMcpServers.ts";
import type { McpServerRegistry } from "../registry.model.ts";
import type { McpConnectionConfig } from "./mcpClientPool.ts";

export function connectionConfigFromRegistry(server: Pick<McpServerRegistry, "id" | "transport">): McpConnectionConfig | null {
  const transport = server.transport;
  if (!transport) return null;
  if (transport.type === "stdio") {
    return transport.command ? { args: transport.args, command: transport.command, cwd: transport.cwd, env: transport.env, id: server.id, type: "stdio" } : null;
  }
  return transport.url ? { headers: transport.headers, id: server.id, type: transport.type, url: transport.url } : null;
}

export function connectionConfigFromStored(server: PiMcpServer): McpConnectionConfig | null {
  if (server.transport_type === "stdio") {
    return server.command ? { args: server.args, command: server.command, cwd: server.cwd || undefined, env: server.env, id: server.id, type: "stdio" } : null;
  }
  return server.url ? { headers: server.headers, id: server.id, type: server.transport_type, url: server.url } : null;
}
