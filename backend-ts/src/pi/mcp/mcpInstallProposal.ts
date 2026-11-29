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

const parameters = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 80, description: "server 名称，例如 GitHub、Filesystem" }),
  reason: Type.String({ minLength: 1, maxLength: 300, description: "为什么需要它、要用来做什么；显示在待确认卡上" }),
  transport: Type.Object({
    type: Type.Union(TRANSPORT_TYPES.map((item) => Type.Literal(item)), { description: "stdio=本机进程；http/streamable_http/sse=远程服务" }),
    command: Type.Optional(Type.String({ maxLength: 300, description: "stdio：可执行程序，例如 npx、uvx、node；不要写 shell 管道" })),
    args: Type.Optional(Type.Array(Type.String({ maxLength: 500 }), { maxItems: 40 })),
    cwd: Type.Optional(Type.String({ maxLength: 500 })),
    url: Type.Optional(Type.String({ maxLength: 1000, description: "远程 MCP 的 https 地址" })),
    env: Type.Optional(Type.Record(Type.String(), Type.String({ maxLength: 1000 }), { description: "非机密环境变量；机密用 required_secrets" })),
    headers: Type.Optional(Type.Record(Type.String(), Type.String({ maxLength: 1000 }), { description: "非机密 header；机密用 required_secrets" }))
  }, { additionalProperties: false }),
  required_secrets: Type.Optional(Type.Array(Type.Object({
    name: Type.String({ minLength: 1, maxLength: 120, description: "环境变量名或 header 名，例如 GITHUB_TOKEN、Authorization" }),
    kind: Type.Union([Type.Literal("env"), Type.Literal("header")]),
    description: Type.Optional(Type.String({ maxLength: 300, description: "去哪里获取、需要什么权限" }))
  }, { additionalProperties: false }), { maxItems: 10 })),
  source_url: Type.Optional(Type.String({ maxLength: 500, description: "这个 MCP 的主页或仓库，方便用户核对" }))
}, { additionalProperties: false });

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
  const tool: ToolDefinition<typeof parameters> = {
    name: "mcp_install_propose",
    label: "提议安装 MCP",
    description: "提议安装一个 MCP server（本机 stdio 进程或远程 HTTP 服务），生成待确认卡；用户同意后才安装。" +
      "安装后默认只启用只读工具，写工具由用户在 MCP 设置里勾选。需要 token/API key 时只在 required_secrets 里列出名字和获取方式，" +
      "不要把密钥写进 env/headers，也不要向用户索要密钥；用户会在 MCP 设置里填写。只提议来源清楚的 server，并给出 source_url。卡片待确认时不要重复提议。",
    parameters,
    async execute(_id, params) {
      const payload = installPayload(db, params as InstallParams);
      const details = await createPendingPiAction(db, context, {
        actionType: MCP_SERVER_INSTALL_ACTION,
        payload,
        rationale: `安装 MCP「${payload.name}」：${payload.command_preview}\n${payload.reason}`
      });
      return { content: [{ type: "text", text: formatModelVisibleToolOutput(details, { source: "tool_output" }) }], details };
    }
  };
  return [tool as unknown as ToolDefinition];
}

function installPayload(db: RunnerDatabase, params: InstallParams): Record<string, unknown> {
  const name = cleanString(params.name);
  const reason = cleanString(params.reason);
  if (!name || !reason) throw new Error("name 和 reason 不能为空");
  const serverID = normalizeID(name);
  if (!serverID) throw new Error("name 需要包含字母或数字");
  const existing = getPiMcpServer(db, serverID);
  if (existing) throw new Error(`已经有同名 MCP server「${existing.name}」（${existing.enabled ? "已启用" : "未启用"}）；换个名字，或请用户在 MCP 设置里修改它`);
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
  if (!TRANSPORT_TYPES.includes(type)) throw new Error("transport.type 不合法");
  if (type === "stdio") {
    const command = cleanString(raw.command);
    if (!command) throw new Error("stdio MCP 需要 transport.command");
    if (/[|;&><`$]/.test(command) || /\s/.test(command)) throw new Error("command 只写可执行程序本身（如 npx），参数放 args，不要用 shell 语法");
    return { args: (raw.args ?? []).map(String), command, ...(cleanString(raw.cwd) ? { cwd: cleanString(raw.cwd) } : {}),
      env: plainValues(raw.env, "env"), type };
  }
  const url = cleanString(raw.url);
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error("远程 MCP 需要合法的 transport.url"); }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("transport.url 必须是 http(s) 地址");
  if (parsed.username || parsed.password) throw new Error("不要把凭据写进 URL；用 required_secrets");
  return { headers: plainValues(raw.headers, "headers"), type, url };
}

function plainValues(value: Record<string, string> | undefined, field: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, child] of Object.entries(value ?? {})) {
    const name = cleanString(key);
    if (!name) continue;
    if (SECRET_NAME_RE.test(name)) throw new Error(`${field}.${name} 看起来是机密，改放到 required_secrets，由用户在设置里填写`);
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
  if (!serverID || !name) throw new Error("安装请求缺少 server 名称");
  if (getPiMcpServer(db, serverID)) throw new Error(`MCP server「${name}」已经存在，这次安装作废`);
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
      next_step: "已保存但未启用：请在「设置 → 高级 → MCP」里填写所需密钥，然后启用并点「检查」读取工具清单。",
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
      next_step: "已保存，但启动或读取工具清单失败；看诊断信息修正命令/地址后，在 MCP 设置里重新「检查」。",
      server_id: serverID,
      status: "failed"
    };
  }
  return {
    disabled_write_tools: capabilities.filter((item) => item.kind === "tool" && !item.enabled).map((item) => item.name),
    enabled: true,
    enabled_tools: capabilities.filter((item) => item.enabled).map((item) => item.name),
    next_step: "只读工具已可用（capability_search 能搜到）；写工具需要用户在 MCP 设置里勾选启用。",
    server_id: serverID,
    status: "installed"
  };
}
