import { type SkillMetadata, type SkillRegistryDiagnostic, readSkillRegistry } from "../../skills/registry.ts";
import type { AssistantTool } from "../../pi/tools/toolProviderEnvelope.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import type { RunnerConfig } from "../../config/env.ts";
import { cleanParam } from "../readApiRoutes.ts";
import { cleanString, type JsonObject, objectValue as jsonObject, positiveInteger } from "../../util/values.ts";
import { libraryRegistryOptions, managedSkillPolicy } from "../../skills/libraryContext.ts";
import { publicJevSkillSettings, registerJevSkillSettingsRoutes } from "../settings/jevSkillSettingsApi.ts";
import { publicIntakeRun, redactedJsonObject, runDiagnostics } from "./piSkillRunViews.ts";
import { HttpError, json } from "../errors.ts";
import { SKILL_RUNTIME_COMPLETED_EVENT } from "../../skills/runtime.ts";
import { loadAssistantToolRegistrySnapshot } from "../../pi/tools/toolRegistrySnapshot.ts";
import { listPiActionEvents, type PiActionEvent, getPiAction } from "../../db/repositories/pi.ts";
import { listIntakeRuns, type IntakeRunStatus, createIntakeRun, getAttentionInboxItem } from "../../db/repositories/intakeRuns.ts";
import { objectBody } from "./piAttentionInboxApi.ts";
import { dirname } from "node:path";
import { visibleManagedSkills, validateManagedSkill } from "../../skills/managedStore.ts";
import { registerSkillLibraryRoutes } from "../settings/skillLibraryApi.ts";
import type { Router } from "../router.ts";
import { DEFAULT_DOMAIN_SKILL_ID } from "../../skills/builtinDomainProposal.ts";
import { buildIntakeSkillInput } from "../../pi/intake/intakeSkillInput.ts";
import { runDomainSkillAndMarkProposal } from "../../pi/tools/domainSkillRun.ts";
import { getContextBundle } from "../../db/repositories/contextBundles.ts";
import { bt } from "../../i18n/text.ts";

export type SkillRouteContext = { config?: RunnerConfig; database: RunnerDatabase; localSkillHomeDir?: string };

export type SkillRegistryView = {
  installed?: string[];
  disabled?: string[];
  jev?: Record<string, unknown>;
  diagnostics: SkillRegistryDiagnostic[];
  items: SkillMetadata[];
  tools: AssistantTool[];
};

export const RUN_STATUSES = new Set(["running", "succeeded", "failed"]);

export function skillsResponse(context?: SkillRouteContext): Response {
  const registry = readRegistry(context);
  return json({ diagnostics: registry.diagnostics, skills: decorateSkills(registry, false) });
}

export function intakeRunsResponse(context: SkillRouteContext | undefined, request: Request): JsonObject[] {
  const db = requireDatabase(context);
  const params = new URL(request.url).searchParams;
  const skill = cleanParam(params.get("skill_id") || params.get("skillId"));
  const limit = queryLimit(params.get("limit"));
  return listIntakeRuns(db, {
    bundleId: queryID(params.get("bundle_id") || params.get("bundleId")),
    limit: 500,
    status: runStatus(params.get("status"))
  }).filter((run) => skill === "" || run.skill_id === skill)
    .slice(0, limit)
    .map(publicIntakeRun);
}

export function domainRunEvents(db: RunnerDatabase): PiActionEvent[] {
  return listPiActionEvents(db, { eventType: SKILL_RUNTIME_COMPLETED_EVENT })
    .filter((event) => cleanString(jsonObject(parseJson(event.payload_json)).kind) === "domain");
}

export function decorateSkills(registry: SkillRegistryView, includeInstructions: boolean): JsonObject[] {
  const items = registry.items.map((skill) => decoratedSkill(skill, registry, includeInstructions));
  if (registry.jev && !registry.items.some(skill => skill.id === "jev-assist")) items.push(jevSkillView(registry.jev));
  return items;
}

export function jevSkillView(settings: Record<string, unknown>): JsonObject {
  return { id: "jev-assist", name: bt("b.http.pi.piSkillsApi.1"), description: bt("b.http.pi.piSkillsApi.2"),
    optional: true, enabled: settings.enabled, installed: settings.installed, availability_status: settings.availability,
    runtime_status: "optional", discovery_status: settings.installed ? "discovered" : "missing", executable: false,
    required_tools: ["jev-assist:tool:jev_classify_report"] };
}

export function decoratedSkill(
  skill: SkillMetadata,
  registry: SkillRegistryView,
  includeInstructions: boolean
): JsonObject {
  const diagnostics = skillDiagnostics(skill, registry.diagnostics);
  const executable = Boolean(skill.execution);
  const manifestOnly = skill.kind === "domain" && !executable;
  const resolvedTools = skill.required_tools.flatMap((grant) => {
    const tool = resolveTool(registry.tools, grant);
    return tool ? [publicResolvedTool(grant, tool)] : [];
  });
  const missingCapabilities = skill.required_tools.filter((grant) => !resolveTool(registry.tools, grant));
  const disabled = registry.disabled?.includes(skill.id) === true;
  const installed = registry.installed?.includes(skill.id) === true;
  const availability = !installed ? "not_installed" : disabled ? "disabled" : diagnostics.length > 0 || manifestOnly ? "blocked" : "ready";
  const { instructions, ...metadata } = skill;
  return {
    ...metadata,
    ...(includeInstructions ? { instructions } : {}),
    availability_status: availability,
    diagnostics,
    discovery_status: "discovered",
    enabled: installed && !disabled && (skill.kind ? diagnostics.length === 0 && !manifestOnly : true),
    executable,
    lifecycle: {
      availability,
      discovery: "discovered",
      execution: "not_executed",
      load: includeInstructions ? "loaded" : "not_loaded"
    },
    load_status: includeInstructions ? "loaded" : "not_loaded",
    missing_capabilities: missingCapabilities,
    resolved_tools: resolvedTools,
    runtime_status: manifestOnly
      ? "manifest_only"
      : skill.kind ? (diagnostics.length === 0 ? "enabled" : "diagnostic") : "metadata_only",
    ...(skill.id === "jev-assist" && registry.jev ? jevSkillView(registry.jev) : {})
  };
}

export function skillDiagnostics(skill: SkillMetadata, diagnostics: SkillRegistryDiagnostic[]): SkillRegistryDiagnostic[] {
  const path = skill.runtime_manifest_path || skill.source_path;
  return diagnostics.filter((item) => item.source_path === path || item.source_path === skill.source_path);
}

export function readRegistry(context?: SkillRouteContext): SkillRegistryView {
  if (!context) return { ...readSkillRegistry(), tools: [] };
  const snapshot = loadAssistantToolRegistrySnapshot(context.database, {
    cliConnectorDirs: context.config?.cliConnectors.manifestDirs ?? []
  });
  const availableTools = snapshot.tools.map((tool) => ({
    aliases: toolAliases(tool.metadata),
    name: tool.name,
    permission: tool.permission,
    provider_id: tool.provider_id
  }));
  const policy = managedSkillPolicy(context.database);
  return { ...readSkillRegistry({ ...libraryRegistryOptions(context.database), availableTools }), installed: [...policy.enabled, ...policy.disabled], disabled: policy.disabled, tools: snapshot.tools, jev: publicJevSkillSettings(context.database) };
}

export function resolveTool(tools: AssistantTool[], grant: string): AssistantTool | undefined {
  const matches = tools.filter((tool) => (
    tool.name === grant ||
    `${tool.provider_id}:${tool.name}` === grant ||
    cleanString(tool.metadata?.capability_id) === grant
  ));
  return matches.length === 1 ? matches[0] : undefined;
}

export function publicResolvedTool(grant: string, tool: AssistantTool): JsonObject {
  return {
    capability_id: cleanString(tool.metadata?.capability_id),
    grant,
    name: tool.name,
    permission: tool.permission,
    provider_id: tool.provider_id,
    status: "resolved"
  };
}

export function toolAliases(metadata: Record<string, unknown> | undefined): string[] {
  const capabilityID = cleanString(metadata?.capability_id);
  return capabilityID === "" ? [] : [capabilityID];
}

export function runStatus(value: string | null): IntakeRunStatus | undefined {
  const status = cleanParam(value);
  if (status === "") return undefined;
  if (!RUN_STATUSES.has(status)) throw new HttpError(400, bt("b.http.pi.piSkillsApi.3"));
  return status as IntakeRunStatus;
}

export function queryID(value: string | null): number | undefined {
  const id = Number(cleanParam(value));
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

export function queryLimit(value: string | null): number {
  const limit = Number(cleanParam(value));
  return Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 100) : 50;
}

export function parseJson(value: unknown): unknown {
  try { return JSON.parse(cleanString(value) || "{}"); } catch { return {}; }
}

export function requireDatabase(context?: SkillRouteContext): RunnerDatabase {
  if (!context?.database) throw new HttpError(503, "database is required");
  return context.database;
}

export function registerPiSkillRoutes(router: Router, context?: SkillRouteContext): void {
  if (context) registerSkillLibraryRoutes(router, context.database, { localHomeDir: context.localSkillHomeDir });
  if (context) registerJevSkillSettingsRoutes(router, context);
  router.get("/api/pi/skills", () => skillsResponse(context));
  router.get("/api/pi/skills/intake-runs", (request) => json(intakeRunsResponse(context, request)));
  router.get("/api/pi/skills/domain-runs", (request) => json(domainRunsResponse(context, request)));
  router.post("/api/pi/skills/:id/intake-runs", (request) => startIntakeRun(context, request));
  router.post("/api/pi/skills/:id/domain-runs", (request) => startDomainRun(context, request));
  router.get("/api/pi/skills/:id", (request) => skillResponse(request, context));
}

export function skillResponse(request: Request, context?: SkillRouteContext): Response {
  const id = skillID(request);
  const registry = readRegistry(context);
  const skill = findSkill(registry.items, id);
  if (!skill && id === "jev-assist" && registry.jev) return json({ diagnostics: [], skill: jevSkillView(registry.jev) });
  if (!skill) throw new HttpError(404, bt("b.http.pi.piSkillsApi.4", { id }));
  return json({ diagnostics: registry.diagnostics, skill: decoratedSkill(skill, registry, true) });
}

export function domainRunsResponse(context: SkillRouteContext | undefined, request: Request): JsonObject[] {
  const db = requireDatabase(context);
  const params = new URL(request.url).searchParams;
  const skill = cleanParam(params.get("skill_id") || params.get("skillId"));
  const itemID = queryID(params.get("item_id") || params.get("itemId"));
  const status = cleanParam(params.get("status"));
  return domainRunEvents(db)
    .map((event) => domainRunView(db, event))
    .filter((run) => skill === "" || run.skill_id === skill)
    .filter((run) => !itemID || run.item_id === itemID)
    .filter((run) => status === "" || run.status === status)
    .sort((left, right) => positiveInteger(right.id) - positiveInteger(left.id))
    .slice(0, queryLimit(params.get("limit")));
}

export async function startIntakeRun(context: SkillRouteContext | undefined, request: Request): Promise<Response> {
  const db = requireDatabase(context);
  const skill = await requireRuntimeSkill(request, context, "intake");
  const body = await objectBody(request);
  const bundle = getContextBundle(db, positiveBodyID(body, "bundle_id"));
  if (!bundle) throw new HttpError(404, "context bundle not found");
  const input = buildIntakeSkillInput(db, bundle);
  const run = createIntakeRun(db, {
    bundle_id: bundle.id,
    input_summary: input as unknown as JsonObject,
    skill_id: skill.id,
    status: "running"
  });
  return json({ created: true, run: publicIntakeRun(run) }, { status: 202 });
}

export async function startDomainRun(context: SkillRouteContext | undefined, request: Request): Promise<Response> {
  const db = requireDatabase(context);
  const skill = await requireRuntimeSkill(request, context, "domain");
  const body = await objectBody(request);
  const item = getAttentionInboxItem(db, positiveBodyID(body, "item_id"));
  if (!item) throw new HttpError(404, "attention inbox item not found");
  const result = await runDomainSkillAndMarkProposal(db, item, skill.id, {
    cliConnectorDirs: context?.config?.cliConnectors.manifestDirs ?? [],
    skill
  });
  return json({ action: result.action, item: result.item, run: latestDomainRun(db, result.action.id) }, { status: 202 });
}

export function latestDomainRun(db: RunnerDatabase, actionID: string): JsonObject | null {
  const event = domainRunEvents(db).filter((item) => item.action_id === actionID).at(-1);
  return event ? domainRunView(db, event) : null;
}

export function domainRunView(db: RunnerDatabase, event: PiActionEvent): JsonObject {
  const eventPayload = redactedJsonObject(parseJson(event.payload_json));
  const action = getPiAction(db, event.action_id);
  const actionPayload = redactedJsonObject(parseJson(action?.payload_json));
  const itemID = positiveInteger(eventPayload.item_id || actionPayload.item_id);
  const item = itemID ? getAttentionInboxItem(db, itemID) : null;
  const error = event.error;
  return {
    id: event.id,
    kind: "domain",
    status: cleanString(eventPayload.status) || (error ? "failed" : "succeeded"),
    proposal_status: action?.status || "",
    skill_id: cleanString(eventPayload.skill_id || actionPayload.skill_id) || DEFAULT_DOMAIN_SKILL_ID,
    item_id: itemID,
    bundle_id: item?.bundle_id ?? 0,
    input_id: itemID,
    input_object: "inbox_item",
    primary_intent: cleanString(eventPayload.primary_intent || actionPayload.primary_intent || item?.primary_intent),
    action_count: positiveInteger(eventPayload.action_count),
    proposal_action_id: event.action_id,
    schema_output: actionPayload,
    error,
    diagnostics: runDiagnostics(error),
    links: {
      context_bundle: item ? `/api/pi/attention-inbox/context-bundles/${item.bundle_id}` : "",
      inbox_item: itemID ? `/api/pi/attention-inbox/items/${itemID}` : "",
      proposal: `/api/pi/actions/${encodeURIComponent(event.action_id)}`
    },
    lifecycle: { execution: "executed" },
    created_at: event.created_at,
    updated_at: action?.updated_at || event.created_at
  };
}

export async function requireRuntimeSkill(
  request: Request,
  context: SkillRouteContext | undefined,
  kind: "domain" | "intake"
): Promise<SkillMetadata> {
  const id = skillID(request);
  const registry = readRegistry(context);
  const skill = findSkill(registry.items, id);
  if (!skill) throw new HttpError(404, bt("b.http.pi.piSkillsApi.4", { id }));
  if (registry.disabled?.includes(skill.id)) throw new HttpError(409, bt("b.http.pi.piSkillsApi.5"));
  if (context) {
    const installed = visibleManagedSkills(dirname(context.database.path)).find(item => item.id === skill.id);
    if (installed) {
      try { await validateManagedSkill(dirname(context.database.path), installed); }
      catch { throw new HttpError(409, bt("b.http.pi.piSkillsApi.6")); }
    }
  }
  if (skill.kind !== kind) throw new HttpError(400, bt("b.http.pi.piSkillsApi.7", { kind }));
  if (kind === "domain" && !skill.execution) throw new HttpError(400, bt("b.http.pi.piSkillsApi.8"));
  const diagnostics = skillDiagnostics(skill, registry.diagnostics);
  if (diagnostics.length > 0) throw new HttpError(400, bt("b.http.pi.piSkillsApi.9"));
  return skill;
}

export function findSkill(skills: SkillMetadata[], id: string): SkillMetadata | undefined {
  const wanted = normalizeID(id);
  return skills.find((skill) => skill.id === wanted || skill.name === wanted);
}

export function positiveBodyID(body: JsonObject, field: "bundle_id" | "item_id"): number {
  const camel = field === "bundle_id" ? "bundleId" : "itemId";
  const id = positiveInteger(body[field] || body[camel]);
  if (!id) throw new HttpError(400, bt("b.http.pi.piSkillsApi.10", { field }));
  return id;
}

export function skillID(request: Request): string {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const value = parts[parts.indexOf("skills") + 1]?.trim() ?? "";
  if (value === "") throw new HttpError(400, bt("b.http.pi.piSkillsApi.11"));
  return decodeURIComponent(value);
}

export function normalizeID(value: unknown): string {
  return cleanString(value).toLowerCase().replace(/[^a-z0-9_:-]+/g, "-").replace(/^-+|-+$/g, "");
}
