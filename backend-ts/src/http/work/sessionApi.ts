import { type ExecutorProvider, type ExecutorProviderId, isExecutorProviderId, type SessionMessageInput, type SessionTurnsListInput } from "../../providers/types.ts";
import type { EventBus } from "../../events/bus.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { cleanParam } from "../readApiRoutes.ts";
import { providersForProjectID } from "../../nodes/remoteExecution.ts";
import { cleanString, firstNonEmpty, isRecord } from "../../util/values.ts";
import type { ExecutorProviderManifest } from "../../providers/core/manifest.ts";
import { assertProviderSessionView, PROVIDER_SESSION_VIEW_CONTRACT, providerSessionDetail } from "../../providers/core/sessionView.ts";
import { redactedUserVisibleText } from "../../util/redact.ts";
import { reconcileCodexSessionIndexes, reconcileCodexSessionIndex } from "./sessionIndexReconciler.ts";
import { HttpError, json } from "../errors.ts";
import { getProject, ProjectNotFoundError, type Project } from "../../db/repositories/projects.ts";
import { getAgentSession, listAgentSessions, listAgentSessionSummaries, type AgentSession, upsertAgentSession } from "../../db/repositories/agentSessions.ts";
import { parseSessionRef, publicAgentSessionOrNull, capableProvider, explicitExecutionPolicy, legacyExecutionPolicyBody, providerScopedModel, isEmptyRolloutError, createSession, withSessionPolicy, assertProviderResult, completedOperationStatus } from "./sessionCapableProvider.ts";
import { DEFAULT_EXECUTION_POLICY } from "../../providers/core/policyContracts.ts";
import { correctedRuntimeRawRef, executionPolicyFromAgentSession, runtimeSettingsFromAgentSession, withSessionRuntimeSettings, runtimeRawRef } from "./sessionRuntimeSettings.ts";
import { objectBody as parseObjectBody } from "../pi/piReportsApi.ts";
import type { Router } from "../router.ts";
import { withRemoteReferencePrompt } from "../projects/remoteReferencePrompt.ts";
import { interruptSession } from "../../runner/interrupt.ts";
import { lastSessionProject } from "../../db/repositories/preferences.ts";
import { continueInterruptedSession } from "./runApi.ts";
import type { RunID } from "../../domain/run/contracts.ts";
import { getRun } from "../../db/repositories/runs.ts";
import { bt } from "../../i18n/text.ts";

export type SessionApiContext = {
  bus?: EventBus;
  database: RunnerDatabase;
  interruptTimeoutMs?: number;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
};

export type QualifiedSessionRef = { key: string; provider: string; sessionId: string };

export async function listSessions(context: SessionApiContext, request: Request) {
  const params = new URL(request.url).searchParams;
  const filter = {
    projectId: cleanParam(params.get("project_id") || params.get("projectId")),
    provider: cleanParam(params.get("provider")),
    role: cleanParam(params.get("role") || params.get("agent_role"))
  };
  const project = filter.projectId ? projectForSession(context, filter.projectId) : null;
  const limit = sessionLimit(params.get("limit"));
  const summary = params.get("view") === "summary";
  const indexed = summary
    ? listAgentSessionSummaries(context.database, { ...filter, limit })
    : listAgentSessions(context.database, { ...filter, limit }).map(publicAgentSession);
  if (filter.role || (filter.provider && !isExecutorProviderId(filter.provider))) {
    return { data: indexed, nextCursor: "" };
  }
  const providers = providersForList(context, filter);
  const merged = new Map(indexed.map((item) => [String(item.id), item]));
  const providerErrors: Array<{ error: string; provider: string }> = [];
  const providerNextCursors: string[] = [];
  for (const provider of providers) {
    try {
      const runtimeStatus = provider.runtimeStatus?.();
      if (runtimeStatus?.ready === false) {
        throw new Error(bt("b.http.work.sessionApi.1", { id: provider.id, value: runtimeStatus.reason || "configuration required" }));
      }
      const result = await provider.listSessions!({
        ...sessionListInput(request),
        ...(project ? { cwd: project.cwd } : {})
      });
      providerNextCursors.push(result.nextCursor ?? "");
      for (const raw of result.data) validateDeclaredSessionView(provider, raw, false);
      if (provider.id === "codex") reconcileCodexSessionIndexes(context.database, result.data);
      for (const raw of result.data) {
        const qualified = qualifiedProviderSession(provider.id, raw);
        const item = summary ? providerListItem(qualified) : qualified;
        const key = String(item.id);
        const existing = merged.get(key);
        const preserveIndexedActivity = provider.id === "codex"
          ? codexProcessNotLoaded(item.status) && indexedActivityWins(existing, item)
          : indexedActivityWins(existing, item);
        const preserveIndexedStatus = preserveIndexedActivity || (provider.id !== "codex" && existing?.status);
        merged.set(key, {
          ...(existing ?? {}),
          ...item,
          // agent_sessions is the provider-neutral lifecycle index. Provider
          // discovery enriches it, but must not downgrade an indexed running
          // session to an idle historical summary.
          ...(preserveIndexedStatus ? { status: existing?.status } : {}),
          ...(preserveIndexedActivity ? { isRunning: true } : {})
        });
      }
    } catch (error) {
      providerErrors.push({ provider: provider.id, error: safeSessionError(error) });
    }
  }
  const data = [...merged.values()]
    .filter((item) => !filter.provider || item.provider === filter.provider)
    .slice(0, limit);
  const nextCursor = providers.length === 1 ? providerNextCursors[0] ?? "" : "";
  return { data, nextCursor, ...(providerErrors.length > 0 ? { provider_errors: providerErrors } : {}) };
}

// 侧栏使用标题、预览、分组、筛选与活动状态。扩展元数据和审批正文由详情接口提供。
function providerListItem(session: Record<string, unknown>): Record<string, unknown> {
  const item: Record<string, unknown> = {};
  for (const key of ["id", "provider", "provider_session_id", "project_id", "name", "preview", "cwd",
    "createdAt", "updatedAt", "status", "isRunning"]) {
    if (session[key] !== undefined) item[key] = session[key];
  }
  if (Array.isArray(session.pending_approvals)) {
    item.pending_approvals = session.pending_approvals.map((approval) => ({ id: approval?.id }));
  }
  return item;
}

/** 会话所属项目在远程节点上时，经该节点的 provider 访问会话。 */
export function sessionProviders(context: SessionApiContext, sessionKey: string): SessionApiContext["providers"] {
  if (sessionKey === "") return context.providers;
  return providersForProjectID(context.database, context.providers, getAgentSession(context.database, sessionKey)?.project_id ?? "");
}

export function providersForList(context: SessionApiContext, filter: { projectId: string; provider: string }): ExecutorProvider[] {
  const wanted = filter.provider || (filter.projectId ? getProject(context.database, filter.projectId)?.provider ?? "" : "");
  const providers = filter.projectId ? providersForProjectID(context.database, context.providers, filter.projectId) : context.providers;
  return Object.values(providers ?? {}).filter((provider): provider is ExecutorProvider => {
    if (!provider || (wanted && provider.id !== wanted)) return false;
    if (!provider.capabilities.includes("sessions") || typeof provider.listSessions !== "function") return false;
    return wanted !== "" || provider.runtimeStatus?.().ready !== false;
  });
}

export function validateDeclaredSessionView(
  provider: ExecutorProvider,
  value: Record<string, unknown>,
  detail: boolean,
  expectedSessionRef = ""
): void {
  const manifest = (provider as ExecutorProvider & { manifest?: ExecutorProviderManifest }).manifest;
  if (manifest?.sessionPresentation?.viewContract !== PROVIDER_SESSION_VIEW_CONTRACT) return;
  assertProviderSessionView(provider.id, value, { detail, expectedSessionRef });
}

export function sessionListInput(request: Request): { cursor: string; limit: number } {
  const params = new URL(request.url).searchParams;
  return { cursor: cleanParam(params.get("cursor")), limit: sessionLimit(params.get("limit")) };
}

export async function asyncResponse(write: () => Promise<unknown>, status = 200): Promise<Response> {
  try {
    return json(await write(), { status });
  } catch (error) {
    if (error instanceof ProjectNotFoundError) throw new HttpError(404, error.message);
    if (error instanceof Error) throw new HttpError(400, safeSessionError(error));
    throw error;
  }
}

export function publicAgentSession(session: AgentSession): Record<string, unknown> {
  return { ...session, id: session.session_key };
}

export function qualifiedProviderSession(provider: string, session: Record<string, unknown>): Record<string, unknown> {
  const providerSessionID = firstNonEmpty(
    cleanString(session.provider_session_id),
    cleanString(session.sessionId),
    cleanString(session.thread_id),
    providerIDFromKey(cleanString(session.id), provider)
  );
  return {
    ...session,
    id: providerSessionID ? `${provider}:${providerSessionID}` : cleanString(session.id),
    provider,
    ...(providerSessionID ? { provider_session_id: providerSessionID } : {})
  };
}

export function providerIDFromKey(value: string, provider: string): string {
  return value.startsWith(`${provider}:`) ? value.slice(provider.length + 1).trim() : "";
}

export function projectForSession(context: SessionApiContext, projectId: string): Project | null {
  if (projectId === "") return null;
  const project = getProject(context.database, projectId);
  if (!project) throw new ProjectNotFoundError();
  return project;
}

export function sessionLimit(value: string | null): number {
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit <= 0) return 50;
  return Math.min(limit, 100);
}

export function stringBody(body: Record<string, unknown>, key: string): string {
  return typeof body[key] === "string" ? body[key].trim() : "";
}

export function indexedActivityWins(
  indexed: Record<string, unknown> | null | undefined,
  discovered: Record<string, unknown>
): boolean {
  if (!indexed || !activeSessionStatus(indexed.status)) return false;
  return discovered.isRunning !== true && !activeSessionStatus(discovered.status);
}

export function activeSessionStatus(value: unknown): boolean {
  const normalized = cleanString(value).toLowerCase().replaceAll("_", "-");
  return ["active", "busy", "in-progress", "inprogress", "running", "streaming"].includes(normalized);
}

export function codexProcessNotLoaded(value: unknown): boolean {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return cleanString((value as Record<string, unknown>).type).toLowerCase() === "notloaded";
  }
  return cleanString(value).toLowerCase().replaceAll("_", "") === "notloaded";
}

export function safeSessionError(error: unknown): string {
  return redactedUserVisibleText(error instanceof Error ? error.message : String(error)).slice(0, 500) || "provider request failed";
}

export async function readSession(context: SessionApiContext, rawSessionID: string, includeTurns = false) {
  const ref = parseSessionRef(rawSessionID);
  const registeredProvider = isExecutorProviderId(ref.provider) ? sessionProviders(context, ref.key)?.[ref.provider] : undefined;
  if (!registeredProvider) {
    const indexed = publicAgentSessionOrNull(getAgentSession(context.database, ref.key));
    if (!indexed) throw new Error(bt("b.http.work.sessionApi.2", { provider: ref.provider }));
    return indexed;
  }
  if (typeof registeredProvider.readSession !== "function") {
    const indexed = publicAgentSessionOrNull(getAgentSession(context.database, ref.key));
    if (!indexed) {
      throw new Error(bt("b.http.work.sessionApi.3", { provider: ref.provider }));
    }
    return await withSessionRuntimeSettings(
      context.database,
      ref.sessionId,
      qualifiedProviderSession(ref.provider, indexed),
      ref.provider
    );
  }
  const provider = capableProvider(context, ref.provider, "sessions", "readSession", ref.key);
  let result: Record<string, unknown>;
  try {
    result = await provider.readSession!(ref.sessionId, { includeTurns });
    validateDeclaredSessionView(provider, result, true, ref.sessionId);
  } catch (error) {
    const fallback = ref.provider === "codex" ? pendingCodexSessionFallback(context.database, ref.sessionId, error) : null;
    if (!fallback) throw error;
    result = fallback;
  }
  if (!includeTurns) result = { ...result, turns: [] };
  if (ref.provider === "codex") reconcileCodexSessionIndex(context.database, ref.sessionId, result);
  const qualified = qualifiedProviderSession(ref.provider, result);
  const indexed = publicAgentSessionOrNull(getAgentSession(context.database, ref.key));
  const merged = { ...(indexed ?? {}), ...qualified };
  const preserveIndexedActivity = ref.provider === "qoder" || ref.provider === "antigravity"
    ? indexedActivityWins(indexed, qualified)
    : ref.provider === "codex" && codexProcessNotLoaded(qualified.status) && indexedActivityWins(indexed, qualified);
  const activityAware = preserveIndexedActivity
    ? { ...merged, status: indexed?.status, isRunning: true }
    : merged;
  const detail = reconcileProviderSessionMetadata(
    context.database,
    ref.provider,
    ref.sessionId,
    activityAware
  );
  return await withSessionRuntimeSettings(
    context.database,
    ref.sessionId,
    detail,
    ref.provider
  );
}

export async function listSessionTurns(
  context: SessionApiContext,
  rawSessionID: string,
  input: SessionTurnsListInput
) {
  const ref = parseSessionRef(rawSessionID);
  const provider = capableProvider(context, ref.provider, "sessions", "readSession", ref.key);
  if (typeof provider.listSessionTurns === "function") {
    return provider.listSessionTurns(ref.sessionId, input);
  }
  const detail = await provider.readSession!(ref.sessionId, { includeTurns: true });
  const turns = Array.isArray(detail.turns) ? detail.turns.filter(isRecord) : [];
  const ordered = input.sortDirection === "asc" ? turns : [...turns].reverse();
  const offset = positiveCursor(input.cursor);
  const limit = input.limit ?? 20;
  const data = ordered.slice(offset, offset + limit);
  const nextOffset = offset + data.length;
  return {
    data,
    ...(nextOffset < ordered.length ? { nextCursor: String(nextOffset) } : {})
  };
}

export function sessionTurnsInput(request: Request): SessionTurnsListInput {
  const params = new URL(request.url).searchParams;
  const itemsView = cleanParam(params.get("items_view"));
  const sortDirection = cleanParam(params.get("sort_direction"));
  return {
    cursor: cleanParam(params.get("cursor")),
    limit: sessionTurnLimit(params.get("limit")),
    itemsView: ["full", "notLoaded", "summary"].includes(itemsView)
      ? itemsView as SessionTurnsListInput["itemsView"]
      : "summary",
    sortDirection: sortDirection === "asc" ? "asc" : "desc"
  };
}

export function includeTurns(request: Request): boolean {
  return ["1", "true"].includes(cleanParam(new URL(request.url).searchParams.get("include_turns")).toLowerCase());
}

export function sessionTurnLimit(value: string | null): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, 50) : 20;
}

export function positiveCursor(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

export function sessionMessageInput(context: SessionApiContext, ref: QualifiedSessionRef, body: Record<string, unknown>): SessionMessageInput {
  const mode = stringBody(body, "mode");
  const indexed = getAgentSession(context.database, ref.key);
  const project = indexed?.project_id ? getProject(context.database, indexed.project_id) : null;
  const stored = runtimeSettingsFromAgentSession(context.database, ref.sessionId, ref.provider);
  const inheritedPolicy = executionPolicyFromAgentSession(context.database, ref.sessionId, ref.provider)
    ?? project?.execution_policy
    ?? structuredClone(DEFAULT_EXECUTION_POLICY);
  const executionPolicy = explicitExecutionPolicy(body)
    ?? legacyExecutionPolicyBody(body, inheritedPolicy)
    ?? inheritedPolicy;
  return {
    projectId: project?.id,
    cwd: project?.cwd ?? "",
    sessionId: ref.sessionId,
    turnId: mode === "steer" ? latestSessionTurnID(context.database, ref) : "",
    prompt: stringBody(body, "prompt"),
    mode,
    model: providerScopedModel(ref.provider, firstNonEmpty(stringBody(body, "model"), stored.model ?? "")),
    reasoningEffort: firstNonEmpty(stringBody(body, "reasoning_effort"), stored.reasoning_effort ?? ""),
    serviceTier: firstNonEmpty(stringBody(body, "service_tier"), stored.service_tier ?? ""),
    approvalPolicy: firstNonEmpty(stringBody(body, "approval_policy"), stored.approval_policy ?? ""),
    sandbox: firstNonEmpty(stringBody(body, "sandbox"), stored.sandbox ?? ""),
    executionPolicy
  };
}

export function sessionID(request: Request): string {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const raw = parts[parts.indexOf("sessions") + 1] ?? "";
  const id = decodeURIComponent(raw).trim();
  if (id === "") throw new HttpError(400, bt("b.http.work.sessionApi.4"));
  return id;
}

export function reconcileProviderSessionMetadata(
  db: RunnerDatabase,
  provider: string,
  sessionId: string,
  detail: Record<string, unknown>
): Record<string, unknown> {
  const indexed = getAgentSession(db, `${provider}:${sessionId}`);
  if (provider === "codex" || !indexed) return detail;
  const status = cleanString(detail.status) || (detail.isRunning === true ? "running" : "");
  const rawRef = correctedRuntimeRawRef(indexed.raw_ref, provider, detail);
  if (!status && !rawRef) return detail;
  const updated = upsertAgentSession(db, {
    provider,
    provider_session_id: sessionId,
    status,
    ...(rawRef ? { raw_ref: rawRef } : {})
  });
  return { ...detail, raw_ref: updated.raw_ref, status: status || detail.status };
}

export function latestSessionTurnID(db: RunnerDatabase, ref: QualifiedSessionRef): string {
  const session = getAgentSession(db, ref.key);
  if (!session?.raw_ref) return "";
  try {
    const raw = JSON.parse(session.raw_ref) as Record<string, unknown>;
    return typeof raw.provider_turn_id === "string" ? raw.provider_turn_id.trim() : "";
  } catch {
    return "";
  }
}

export function pendingCodexSessionFallback(db: RunnerDatabase, sessionId: string, error: unknown): Record<string, unknown> | null {
  if (!isEmptyRolloutError(error)) return null;
  const session = getAgentSession(db, `codex:${sessionId}`);
  if (!session) return null;
  return providerSessionDetail("codex", {
    sessionRef: session.provider_session_id,
    name: session.preview,
    preview: session.preview,
    status: session.status || "running",
    turns: [],
    isRunning: ["running", "active", "busy", "inprogress"].includes(session.status.toLowerCase()),
    extensions: { ephemeral: false }
  });
}

export function registerSessionRoutes(router: Router, context: SessionApiContext): void {
  router.get("/api/sessions", (request) => asyncResponse(() => listSessions(context, request)));
  router.post("/api/sessions", async (request) => {
    const body = await parseObjectBody(request);
    return asyncResponse(() => createSession(context, body), 201);
  });
  router.get("/api/sessions/preferences", () => json({ last_project_id: lastSessionProject(context.database) }));
  router.get("/api/sessions/:id", (request) => asyncResponse(() => readSession(
    context,
    sessionID(request),
    includeTurns(request)
  )));
  router.get("/api/sessions/:id/turns", (request) => asyncResponse(() => listSessionTurns(
    context,
    sessionID(request),
    sessionTurnsInput(request)
  )));
  router.post("/api/sessions/:id/messages", async (request) => {
    const body = await parseObjectBody(request);
    return asyncResponse(() => sessionMessage(context, sessionID(request), body), 201);
  });
  router.post("/api/sessions/:id/interrupt", (request) => asyncResponse(() => interruptSession(context.database, sessionID(request), {
    bus: context.bus,
    interruptTimeoutMs: context.interruptTimeoutMs,
    providers: context.providers
  })));
}

export async function sessionMessage(context: SessionApiContext, rawSessionID: string, body: Record<string, unknown>) {
  const ref = parseSessionRef(rawSessionID);
  if (!isExecutorProviderId(ref.provider)) throw new Error(bt("b.http.work.sessionApi.5", { provider: ref.provider }));
  const provider = capableProvider(context, ref.provider, "resume_session", "sendSessionMessage", ref.key);
  const input = withSessionPolicy(provider, sessionMessageInput(context, ref, body), "local-user");
  input.prompt = await withRemoteReferencePrompt(input.cwd ?? "", input.prompt ?? "", body.references);
  // 会话页继续已中断的 Codex 任务时，由原 Run 接管新回合和完成事件。
  const linked = provider.id === "codex" && input.mode !== "steer"
    ? context.database.sqlite.query<{ run_id: RunID }, [string, string]>(`
      select r.run_id from issue_runs r join issues i on i.id=r.issue_id
      where r.provider=? and r.provider_session_id=? and r.ended_at='' and i.status='in_progress'
      limit 2
    `).all(provider.id, ref.sessionId)
    : [];
  if (linked.length > 1) throw new Error(bt("b.http.work.sessionApi.6"));
  const run = linked[0] && getRun(context.database, linked[0].run_id);
  const result = run ? await continueInterruptedSession(context, run, provider, input) : await provider.sendSessionMessage!(input);
  assertProviderResult(provider.id, result.provider);
  const status = (run && getAgentSession(context.database, ref.key)?.status) || completedOperationStatus(provider.id, input.prompt, result.turn_id);
  if (!run) persistSessionTurn(context, provider.id, input, result.provider_session_id, result.turn_id, status);
  return { thread_id: result.provider_session_id, turn_id: result.turn_id, provider: provider.id, status, isRunning: ["running", "active", "busy", "inprogress"].includes(status.toLowerCase()) };
}

export function persistSessionTurn(
  context: SessionApiContext,
  provider: ExecutorProviderId,
  input: SessionMessageInput,
  sessionId: string,
  turnId: string,
  status: string
): void {
  if (sessionId === "") return;
  upsertAgentSession(context.database, {
    provider,
    provider_session_id: sessionId,
    project_id: input.projectId ?? "",
    raw_ref: {
      ...runtimeSettingsFromAgentSession(context.database, sessionId, provider),
      ...runtimeRawRef(input, turnId, provider)
    },
    status
  });
}
