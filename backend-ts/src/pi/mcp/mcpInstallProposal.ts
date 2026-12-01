import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { replacePiMcpCapabilitiesForServer } from "../../db/repositories/piMcpCapabilities.ts";
import { getPiMcpServer, normalizeID, patchPiMcpServer, redactionFor, upsertPiMcpServer } from "../../db/repositories/piMcpServers.ts";
import { closeMcpClient } from "../../mcp/client/mcpClientPool.ts";
import { introspectMcpServer } from "../../mcp/discovery/introspector.ts";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { createPendingPiAction, type PiActionContext } from "../actions/actionEngine.ts";
import { cleanString, objectValue } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";

/**
 * 玄武提议安装 MCP server：生成一张待确认卡，用户同意后才写入配置、启动并读取工具清单。
 * 安装后默认只启用只读工具；写工具由用户在 MCP 设置里勾选。需要凭据的 server 先保存为未启用，
 * 由用户在设置里填好密钥再启用 —— 玄武看不到、也不经手密钥。
 */

export const MCP_SERVER_INSTALL_ACTION = "mcp.server.install";
export const MCP_INSTALL_TOOL_NAMES = ["mcp_install_propose"] as const;

const SECRET_NAME_RE = /secret|token|password|passwd|credential|api[_-]?key|authorization|cookie|private/i;
const TRANSPORT_TYPES = ["stdio", "http", "sse", "streamable_http"] as const;
type TransportType = (typeof TRANSPORT_TYPES)[number];

const parameters = () => (Type.Object({
  name: Type.String({ minLength: 1, maxLength: 80, description: bt("b.pi.mcp.mcpInstallProposal.1") }),
  reason: Type.String({ minLength: 1, maxLength: 300, description: bt("b.pi.mcp.mcpInstallProposal.2") }),
  transport: Type.Object({
    type: Type.Union(TRANSPORT_TYPES.map((item) => Type.Literal(item)), { description: bt("b.pi.mcp.mcpInstallProposal.3") }),
    command: Type.Optional(Type.String({ maxLength: 300, description: bt("b.pi.mcp.mcpInstallProposal.4") })),
    args: Type.Optional(Type.Array(Type.String({ maxLength: 500 }), { maxItems: 40 })),
    cwd: Type.Optional(Type.String({ maxLength: 500 })),
    url: Type.Optional(Type.String({ maxLength: 1000, description: bt("b.pi.mcp.mcpInstallProposal.5") })),
    env: Type.Optional(Type.Record(Type.String(), Type.String({ maxLength: 1000 }), { description: bt("b.pi.mcp.mcpInstallProposal.6") })),
    headers: Type.Optional(Type.Record(Type.String(), Type.String({ maxLength: 1000 }), { description: bt("b.pi.mcp.mcpInstallProposal.7") }))
  }, { additionalProperties: false }),
  required_secrets: Type.Optional(Type.Array(Type.Object({
    name: Type.String({ minLength: 1, maxLength: 120, description: bt("b.pi.mcp.mcpInstallProposal.8") }),
    kind: Type.Union([Type.Literal("env"), Type.Literal("header")]),
    description: Type.Optional(Type.String({ maxLength: 300, description: bt("b.pi.mcp.mcpInstallProposal.9") }))
  }, { additionalProperties: false }), { maxItems: 10 })),
  source_url: Type.Optional(Type.String({ maxLength: 500, description: bt("b.pi.mcp.mcpInstallProposal.10") }))
}, { additionalProperties: false }));

type InstallParams = {
  name: string;
  reason: string;
  required_secrets?: { description?: string; kind: "env" | "header"; name: string }[];
  source_url?: string;
  transport: {
    args?: string[]; command?: string; cwd?: string; env?: Record<string, string>;
    headers?: Record<string, string>; type: TransportType; url?: string;
  };
};

export function createMcpInstallTools(db: RunnerDatabase, context: PiActionContext): ToolDefinition[] {
  const tool: ToolDefinition<ReturnType<typeof parameters>> = {
    name: "mcp_install_propose",
    label: bt("b.pi.mcp.mcpInstallProposal.11"),
    description: bt("b.pi.mcp.mcpInstallProposal.12") +
      bt("b.pi.mcp.mcpInstallProposal.13") +
      bt("b.pi.mcp.mcpInstallProposal.14"),
    parameters: parameters(),
    async execute(_id, params) {
      const payload = installPayload(db, params as InstallParams);
      const details = await createPendingPiAction(db, context, {
        actionType: MCP_SERVER_INSTALL_ACTION,
        payload,
        rationale: bt("b.pi.mcp.mcpInstallProposal.15", { name: payload.name, command_preview: payload.command_preview, reason: payload.reason })
      });
      return { content: [{ type: "text", text: formatModelVisibleToolOutput(details, { source: "tool_output" }) }], details };
    }
  };
  return [tool as unknown as ToolDefinition];
}

function installPayload(db: RunnerDatabase, params: InstallParams): Record<string, unknown> {
  const name = cleanString(params.name);
  const reason = cleanString(params.reason);
  if (!name || !reason) throw new Error(bt("b.pi.mcp.mcpInstallProposal.16"));
  const serverID = normalizeID(name);
  if (!serverID) throw new Error(bt("b.pi.mcp.mcpInstallProposal.17"));
  const existing = getPiMcpServer(db, serverID);
  if (existing) throw new Error(bt("b.pi.mcp.mcpInstallProposal.20", { name: existing.name, value: existing.enabled ? bt("b.pi.mcp.mcpInstallProposal.18") : bt("b.pi.mcp.mcpInstallProposal.19") }));
  const transport = normalizedTransport(params.transport);
  const secrets = (params.required_secrets ?? []).map((item) => ({
    description: cleanString(item.description), kind: item.kind, name: cleanString(item.name)
  })).filter((item) => item.name);
  return {
    command_preview: commandPreview(transport),
    name,
    reason,
    required_secrets: secrets,
    server_id: serverID,
    source_url: cleanString(params.source_url),
    transport
  };
}

function normalizedTransport(raw: InstallParams["transport"]): InstallParams["transport"] {
  const type = raw.type;
  if (!TRANSPORT_TYPES.includes(type)) throw new Error(bt("b.pi.mcp.mcpInstallProposal.21"));
  if (type === "stdio") {
    const command = cleanString(raw.command);
    if (!command) throw new Error(bt("b.pi.mcp.mcpInstallProposal.22"));
    if (/[|;&><`$]/.test(command) || /\s/.test(command)) throw new Error(bt("b.pi.mcp.mcpInstallProposal.23"));
    return { args: (raw.args ?? []).map(String), command, ...(cleanString(raw.cwd) ? { cwd: cleanString(raw.cwd) } : {}),
      env: plainValues(raw.env, "env"), type };
  }
  const url = cleanString(raw.url);
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error(bt("b.pi.mcp.mcpInstallProposal.24")); }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error(bt("b.pi.mcp.mcpInstallProposal.25"));
  if (parsed.username || parsed.password) throw new Error(bt("b.pi.mcp.mcpInstallProposal.26"));
  return { headers: plainValues(raw.headers, "headers"), type, url };
}

function plainValues(value: Record<string, string> | undefined, field: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, child] of Object.entries(value ?? {})) {
    const name = cleanString(key);
    if (!name) continue;
    if (SECRET_NAME_RE.test(name)) throw new Error(bt("b.pi.mcp.mcpInstallProposal.27", { field, name }));
    out[name] = String(child ?? "");
  }
  return out;
}

function commandPreview(transport: InstallParams["transport"]): string {
  if (transport.type === "stdio") return [transport.command, ...(transport.args ?? [])].join(" ").slice(0, 400);
  return `${transport.type} ${transport.url}`;
}

/** 用户同意后执行：写配置、启动、读取工具清单；默认只启用只读能力。 */
export async function executeMcpServerInstall(db: RunnerDatabase, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const serverID = cleanString(payload.server_id);
  const name = cleanString(payload.name);
  if (!serverID || !name) throw new Error(bt("b.pi.mcp.mcpInstallProposal.28"));
  if (getPiMcpServer(db, serverID)) throw new Error(bt("b.pi.mcp.mcpInstallProposal.29", { name }));
  const transport = objectValue(payload.transport) as InstallParams["transport"];
  const secrets = Array.isArray(payload.required_secrets) ? payload.required_secrets.map(objectValue) : [];
  const env = transport.type === "stdio" ? transport.env ?? {} : {};
  const headers = transport.type === "stdio" ? {} : transport.headers ?? {};
  const needsSecrets = secrets.length > 0;
  upsertPiMcpServer(db, {
    ...(transport.type === "stdio"
      ? { args: transport.args ?? [], command: cleanString(transport.command), cwd: cleanString(transport.cwd), env, transport_type: "stdio" as const }
      : { headers, transport_type: transport.type, url: cleanString(transport.url) }),
    approval_granted_at: new Date().toISOString(),
    description: cleanString(payload.reason),
    enabled: !needsSecrets,
    id: serverID,
    metadata: { installed_by: "pi_proposal", setup_fields: secrets, source_url: cleanString(payload.source_url) },
    name,
    readiness: needsSecrets ? "needs_secrets" : "not_introspected",
    redaction: redactionFor(env, headers),
    risk_level: "medium",
    source: "pi_proposal",
    source_path: "pi_proposal",
    status: "configured"
  });
  if (needsSecrets) {
    return {
      enabled: false,
      missing_secrets: secrets.map((item) => cleanString(item.name)),
      next_step: bt("b.pi.mcp.mcpInstallProposal.30"),
      server_id: serverID,
      status: "needs_secrets"
    };
  }
  const result = await introspectMcpServer(getPiMcpServer(db, serverID)!);
  const capabilities = replacePiMcpCapabilitiesForServer(db, serverID,
    result.capabilities.map((capability) => ({ ...capability, enabled: capability.read_only === true })));
  patchPiMcpServer(db, serverID, {
    diagnostics: result.diagnostics, last_introspected_at: new Date().toISOString(),
    metadata: { ...getPiMcpServer(db, serverID)!.metadata, server_info: result.serverInfo ?? {},
      ...(result.instructions ? { instructions: result.instructions.slice(0, 4000) } : {}) },
    readiness: result.readiness, status: result.status
  });
  if (result.status !== "available") {
    await closeMcpClient(serverID);
    return {
      diagnostics: result.diagnostics,
      enabled: true,
      next_step: bt("b.pi.mcp.mcpInstallProposal.31"),
      server_id: serverID,
      status: "failed"
    };
  }
  return {
    disabled_write_tools: capabilities.filter((item) => item.kind === "tool" && !item.enabled).map((item) => item.name),
    enabled: true,
    enabled_tools: capabilities.filter((item) => item.enabled).map((item) => item.name),
    next_step: bt("b.pi.mcp.mcpInstallProposal.32"),
    server_id: serverID,
    status: "installed"
  };
}
