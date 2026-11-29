import { listPiMcpCapabilities, patchPiMcpCapability, replacePiMcpCapabilitiesForServer } from "../../db/repositories/piMcpCapabilities.ts";
import { deletePiMcpServer, getPiMcpServer, listPiMcpServers, normalizeID, patchPiMcpServer, redactionFor, upsertPiMcpServer, type PiMcpServer, type PiMcpServerInput } from "../../db/repositories/piMcpServers.ts";
import { listMcpDiscoverySources, scanMcpDiscoverySources } from "../../mcp/discovery/detectors.ts";
import { introspectMcpServer } from "../../mcp/discovery/introspector.ts";
import { closeMcpClient } from "../../mcp/client/mcpClientPool.ts";
import { mcpOAuthStatus } from "../../mcp/client/mcpOAuth.ts";
import { registerPiMcpOAuthRoutes } from "./piMcpOAuthApi.ts";
import {
  listPiMcpApprovalGrants,
  revokePiMcpApprovalGrant,
  revokePiMcpApprovalGrants
} from "../../db/repositories/pi.ts";
import type { McpDiscoveryServer, McpDiscoveryTransport } from "../../mcp/discovery/types.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { cleanString, isRecord, objectValue } from "../../util/values.ts";

type PiMcpDiscoveryContext = { database: RunnerDatabase };

export function registerPiMcpDiscoveryRoutes(router: Router, context: PiMcpDiscoveryContext): void {
  router.get("/api/pi/mcp/discovery/sources", () => sourcesResponse());
  router.post("/api/pi/mcp/discovery/scan", (request) => scanResponse(context, request));
  router.get("/api/pi/mcp/discovery/results", () => resultsResponse(context));
  router.post("/api/pi/mcp/servers", (request) => createServerResponse(context, request));
  router.patch("/api/pi/mcp/servers/:id", (request) => patchServerResponse(context, request));
  router.delete("/api/pi/mcp/servers/:id", (request) => deleteServerResponse(context, request));
  router.post("/api/pi/mcp/servers/:id/introspect", (request) => introspectResponse(context, request));
  router.patch("/api/pi/mcp/capabilities/:id", (request) => patchCapabilityResponse(context, request));
  router.delete("/api/pi/mcp/approval-grants/:id", (request) => revokeGrantResponse(context, request));
  registerPiMcpOAuthRoutes(router, context, refreshServerCapabilities);
}

/** 界面只拿得到 [redacted]；原样回传的值保留已存的密钥，新填的值覆盖。 */
function keepRedactedSecrets(patch: Partial<PiMcpServerInput>, existing: PiMcpServer | null): Partial<PiMcpServerInput> {
  if (!existing) return patch;
  const keep = (next: Record<string, string> | undefined, stored: Record<string, string>) => next && Object.fromEntries(
    Object.entries(next).map(([key, value]) => [key, value === "[redacted]" ? stored[key] ?? "" : value]));
  const merged = { ...patch, ...(patch.env ? { env: keep(patch.env, existing.env) } : {}), ...(patch.headers ? { headers: keep(patch.headers, existing.headers) } : {}) };
  if (patch.env || patch.headers) merged.redaction = redactionFor(merged.env ?? existing.env, merged.headers ?? existing.headers);
  // 补齐了所需密钥：不再标记为 needs_secrets，等用户点「检查」读取工具清单。
  if (existing.readiness === "needs_secrets" && (patch.env || patch.headers)) merged.readiness = "not_introspected";
  return merged;
}

function sourcesResponse(): Response {
  return json({ sources: listMcpDiscoverySources() });
}

async function scanResponse(context: PiMcpDiscoveryContext, request: Request): Promise<Response> {
  const body = objectValue(await parseJsonBody(request));
  const scan = await scanMcpDiscoverySources({ sources: stringList(body.sources), workspaceDir: cleanString(body.workspace_dir ?? body.workspaceDir) });
  const now = new Date().toISOString();
  const servers = scan.servers.map((server) => upsertPiMcpServer(context.database, serverInput(server, now)));
  return json(redactSecrets({ diagnostics: scan.diagnostics, scan_id: crypto.randomUUID(), servers: servers.map((server) => publicServer(server)) }));
}

function resultsResponse(context: PiMcpDiscoveryContext): Response {
  const servers = listPiMcpServers(context.database).map((server) => publicServer(server, mcpOAuthStatus(context.database, server.id)));
  const capabilities = listPiMcpCapabilities(context.database).map(publicCapability);
  const approval_grants = listPiMcpApprovalGrants(context.database).map(publicApprovalGrant);
  return json(redactSecrets({ approval_grants, capabilities, servers }));
}

async function createServerResponse(context: PiMcpDiscoveryContext, request: Request): Promise<Response> {
  const input = manualServerInput(objectValue(await parseJsonBody(request)));
  const server = upsertPiMcpServer(context.database, input);
  return json(redactSecrets({ server: publicServer(server) }));
}

async function patchServerResponse(context: PiMcpDiscoveryContext, request: Request): Promise<Response> {
  const id = pathID(request, "servers");
  const body = objectValue(await parseJsonBody(request));
  const existing = getPiMcpServer(context.database, id);
  const patch = keepRedactedSecrets(patchInput(body), existing);
  if (patch.enabled === false || body.transport !== undefined) {
    revokePiMcpApprovalGrants(context.database, { serverID: id });
  }
  const server = patchPiMcpServer(context.database, id, patch);
  if (!server) throw new HttpError(404, "MCP server 不存在");
  if (patch.enabled === false || body.transport !== undefined) await closeMcpClient(id);
  return json(redactSecrets({ server: publicServer(server) }));
}

async function deleteServerResponse(context: PiMcpDiscoveryContext, request: Request): Promise<Response> {
  const id = pathID(request, "servers");
  if (!deletePiMcpServer(context.database, id)) throw new HttpError(404, "MCP server 不存在");
  await closeMcpClient(id);
  return json({ ok: true });
}

async function introspectResponse(context: PiMcpDiscoveryContext, request: Request): Promise<Response> {
  return json(redactSecrets(await refreshServerCapabilities(context.database, pathID(request, "servers"))));
}

async function refreshServerCapabilities(database: RunnerDatabase, id: string): Promise<Record<string, unknown>> {
  const context = { database };
  const server = getPiMcpServer(context.database, id);
  if (!server) throw new HttpError(404, "MCP server 不存在");
  const result = await introspectMcpServer(server);
  const current = getPiMcpServer(context.database, id);
  if (!current || JSON.stringify(current) !== JSON.stringify(server)) {
    throw new HttpError(409, "MCP server 在检查期间发生变化，请重试");
  }
  // Introspection is the authority for tool schemas and annotations. Revoke
  // project grants before replacing that contract so stale grants never remain
  // visible or reusable after a server upgrade.
  revokePiMcpApprovalGrants(context.database, { serverID: id });
  const capabilities = replacePiMcpCapabilitiesForServer(context.database, id, result.capabilities);
  const updated = patchPiMcpServer(context.database, id, {
    diagnostics: result.diagnostics, last_introspected_at: new Date().toISOString(), metadata: { ...server.metadata, server_info: result.serverInfo ?? {}, ...(result.instructions ? { instructions: result.instructions.slice(0, 4000) } : {}) },
    readiness: result.readiness, status: result.status
  });
  return { capabilities: capabilities.map(publicCapability), diagnostics: result.diagnostics, server: updated && publicServer(updated) };
}

async function patchCapabilityResponse(context: PiMcpDiscoveryContext, request: Request): Promise<Response> {
  const id = pathID(request, "capabilities");
  const body = objectValue(await parseJsonBody(request));
  if (body.enabled === false || body.permission !== undefined || body.risk_level !== undefined ||
      body.read_only !== undefined || body.requires_confirmation !== undefined) {
    revokePiMcpApprovalGrants(context.database, { capabilityID: id });
  }
  const capability = patchPiMcpCapability(context.database, id, capabilityPatch(body));
  if (!capability) throw new HttpError(404, "MCP capability 不存在");
  return json(redactSecrets({ capability: publicCapability(capability) }));
}

function revokeGrantResponse(context: PiMcpDiscoveryContext, request: Request): Response {
  if (!revokePiMcpApprovalGrant(context.database, pathID(request, "approval-grants"))) {
    throw new HttpError(404, "MCP approval grant 不存在");
  }
  return json({ ok: true });
}

function serverInput(server: McpDiscoveryServer, now: string): PiMcpServerInput {
  const transport = server.transport;
  return { args: transport.type === "stdio" ? transport.args ?? [] : [], command: transport.type === "stdio" ? transport.command : "",
    cwd: transport.type === "stdio" ? transport.cwd : "", description: server.description, diagnostics: server.diagnostics ?? [],
    env: transport.type === "stdio" ? transport.env ?? {} : {}, headers: transport.type === "stdio" ? {} : transport.headers ?? {},
    id: server.id, last_scan_at: now, metadata: server.metadata ?? {}, name: server.name, readiness: "not_introspected",
    risk_level: server.risk_level ?? "medium", source: server.source, source_path: server.source_path, status: "discovered",
    transport_type: transport.type, url: transport.type === "stdio" ? "" : transport.url };
}

function manualServerInput(body: Record<string, unknown>): PiMcpServerInput {
  const name = cleanString(body.name) || "Manual MCP";
  const transport = transportInput(objectValue(body.transport));
  return { ...transportFields(transport), description: cleanString(body.description), id: cleanString(body.id) || normalizeID(name),
    name, readiness: "not_introspected", redaction: redactionFor(transportEnv(transport), transportHeaders(transport)),
    risk_level: "medium", source: "manual", source_path: "manual", status: "configured" };
}

function patchInput(body: Record<string, unknown>): Partial<PiMcpServerInput> {
  const transport = body.transport === undefined ? undefined : transportInput(objectValue(body.transport));
  const approvalMode = cleanString(body.approval_mode ?? body.approvalMode);
  if (approvalMode && !["dangerous_only", "every_write", "read_only"].includes(approvalMode)) {
    throw new HttpError(400, "approval_mode 不合法");
  }
  const grantsApproval = body.enabled === true || approvalMode !== "";
  return { ...(body.enabled === undefined ? {} : { enabled: body.enabled === true }),
    ...(approvalMode ? { approval_mode: approvalMode as "dangerous_only" | "every_write" | "read_only" } : {}),
    ...(grantsApproval ? { approval_granted_at: new Date().toISOString() } : {}),
    ...(body.name === undefined ? {} : { name: cleanString(body.name) }),
    ...(transport ? transportFields(transport) : {}) };
}

function transportInput(raw: Record<string, unknown>): McpDiscoveryTransport {
  const type = cleanString(raw.type).toLowerCase();
  if (type === "http" || type === "sse" || type === "streamable_http") return { headers: stringRecord(raw.headers), type, url: cleanString(raw.url) };
  return { args: stringList(raw.args), command: cleanString(raw.command), cwd: cleanString(raw.cwd), env: stringRecord(raw.env), type: "stdio" };
}

function transportFields(transport: McpDiscoveryTransport): Partial<PiMcpServerInput> {
  if (transport.type === "stdio") return { args: transport.args ?? [], command: transport.command, cwd: transport.cwd, env: transport.env ?? {}, transport_type: "stdio" };
  return { headers: transport.headers ?? {}, transport_type: transport.type, url: transport.url };
}

function capabilityPatch(body: Record<string, unknown>) {
  return { ...(body.enabled === undefined ? {} : { enabled: body.enabled === true }),
    ...(body.permission === undefined ? {} : { permission: cleanString(body.permission) as "read" | "write" | "admin" }),
    ...(body.read_only === undefined ? {} : { read_only: body.read_only === true }),
    ...(body.requires_confirmation === undefined ? {} : { requires_confirmation: body.requires_confirmation === true }),
    ...(body.risk_level === undefined ? {} : { risk_level: cleanString(body.risk_level) as "low" | "medium" | "high" }),
    ...(body.timeout_ms === undefined ? {} : { timeout_ms: numberInput(body.timeout_ms) }) };
}

function publicServer(server: PiMcpServer, oauth?: ReturnType<typeof mcpOAuthStatus>): Record<string, unknown> {
  return { ...server, ...(oauth ? { sign_in: oauth } : {}), transport: { args: server.args, command: server.command, cwd: server.cwd, env: redactRecord(server.env),
    headers: redactRecord(server.headers), type: server.transport_type, url: server.url } };
}

function publicCapability(capability: unknown): unknown {
  return capability;
}

function publicApprovalGrant(grant: ReturnType<typeof listPiMcpApprovalGrants>[number]): Record<string, unknown> {
  return {
    capability_id: grant.capability_id,
    created_at: grant.created_at,
    granted_by: grant.granted_by,
    id: grant.id,
    project_id: grant.project_id,
    reason: grant.reason
  };
}

export function pathID(request: Request, marker: string): string {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const value = parts[parts.indexOf(marker) + 1]?.trim() ?? "";
  if (!value) throw new HttpError(400, "id 不能为空");
  return decodeURIComponent(value);
}

export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, sensitiveKey(key) ? redactValue(child) : redactSecrets(child)]));
}

function redactValue(value: unknown): unknown {
  if (isRecord(value)) return redactRecord(value as Record<string, string>);
  if (Array.isArray(value)) return value.map(() => "[redacted]");
  return value === "" || value === undefined ? value : "[redacted]";
}

function redactRecord(value: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.keys(value).map((key) => [key, value[key] ? "[redacted]" : ""]));
}

function transportEnv(transport: McpDiscoveryTransport): Record<string, string> {
  return transport.type === "stdio" ? transport.env ?? {} : {};
}

function transportHeaders(transport: McpDiscoveryTransport): Record<string, string> {
  return transport.type === "stdio" ? {} : transport.headers ?? {};
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map(cleanString).filter(Boolean);
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [cleanString(key), cleanString(child)]).filter(([key]) => key));
}

function numberInput(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function sensitiveKey(key: string): boolean {
  return /secret|token|password|passwd|credential|api[_-]?key|authorization|auth|env|headers/i.test(key);
}
