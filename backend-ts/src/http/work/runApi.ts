import { stringParams } from "./handoffApi.ts";
import { cleanString } from "../../util/values.ts";
import type { ReadApiContext } from "../readApiContext.ts";
import { json } from "../errors.ts";
import { RUN_STATUSES, type RunID, type WorkID } from "../../domain/run/contracts.ts";
import { RunCommandConflictError, RunCommandValidationError, type PreparedProviderMutation, findLifecycleEvents, RUN_LIFECYCLE_EVENT_TYPES } from "../../domain/run/lifecycleStore.ts";
import { countRuns, getRun, listRunItems, listRuns, listRunWorkGroups, type RunDetail, type RunListFilter, type RunAttemptView } from "../../db/repositories/runs.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { assertKeys, latestAttempt, revisionInput, auditInput, requiredString, issueIDFromWorkID, detailResponse, transcriptResponse, runID, actionInput, objectBody } from "./runTranscript.ts";
import { providersForProjectID } from "../../nodes/remoteExecution.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { startProjectLoop } from "../../runner/projectLoopManager.ts";
import { isExecutorProviderId, type ExecutorProvider, type ExecutorProviderId, type SessionMessageInput, type SessionMessageResult, type ProviderEvent } from "../../providers/types.ts";
import { completeRunAttemptStart, completeRunInterrupt, failRunAttemptStart, failRunInterrupt, prepareRunAttempt, prepareRunInterrupt, requestNewRun } from "../../domain/run/service.ts";
import { updateIssueRuntime } from "../../db/repositories/issueRuns.ts";
import { upsertAgentSession } from "../../db/repositories/agentSessions.ts";
import { reattachProviderEventSink } from "../../runner/providerRuntimeEvents.ts";
import { withSessionPolicy } from "./sessionCapableProvider.ts";
import { sessionMessageInput } from "./sessionApi.ts";
import { runtimeRawRef } from "./sessionRuntimeSettings.ts";
import type { Router } from "../router.ts";
import { runTurnDetail } from "./runTurnDetail.ts";
import { bt } from "../../i18n/text.ts";

export type PageInput = { page: number; page_size: number };

export type RunAction = "interrupt" | "resume" | "retry";

export type RunTranscriptRow = { created_at: string; id: number; payload: string };

export const DEFAULT_PAGE_SIZE = 50;

export const MAX_PAGE_SIZE = 100;

export const RUN_LIST_SLOW_THRESHOLD_MS = 250;

export const RUN_HTTP_POLICY_REF = "xuanwu-run-http-authenticated-control-v1";

export const RUN_READ_AUTHORITY = "issue_runs";

export const RUN_WRITE_AUTHORITY = "domain-run-command-service-over-issue_runs";

export function slowRunListLogEntry(
  request: Request,
  durationMs: number,
  status: number
): Record<string, unknown> | undefined {
  if (durationMs < RUN_LIST_SLOW_THRESHOLD_MS) return undefined;
  const params = new URL(request.url).searchParams;
  return {
    duration_ms: Math.round(durationMs),
    event: "runner.run_list_slow",
    page: safePositiveInteger(params.get("page"), 1),
    page_size: safePositiveInteger(params.get("page_size"), DEFAULT_PAGE_SIZE),
    project_filter: Boolean(cleanString(params.get("project_id"))),
    provider_filter_count: params.getAll("provider").filter(Boolean).length,
    status,
    status_filter_count: params.getAll("status").filter(Boolean).length,
    work_filter: Boolean(cleanString(params.get("work_id")))
  };
}

export function safePositiveInteger(value: string | null, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function listResponse(context: ReadApiContext, request: Request): Record<string, unknown> {
  const database = context.readDatabase ?? context.database;
  const params = new URL(request.url).searchParams;
  const projectID = cleanString(params.get("project_id"));
  if (projectID && !getProject(database, projectID)) {
    throw runError(404, "project_not_found", "Project not found");
  }
  const workIDValue = cleanString(params.get("work_id"));
  const workIDFilter = workIDValue ? canonicalWorkID(workIDValue) : undefined;
  const providers = stringParams(params, "provider");
  const statuses = enumParams(params, "status", RUN_STATUSES);
  const sort = enumParam(
    params.get("sort"),
    ["created_at", "provider", "status", "updated_at"] as const,
    "updated_at",
    "sort"
  );
  const order = enumParam(params.get("order"), ["asc", "desc"] as const, "desc", "order");
  const page = pageInput(params);
  const filter: RunListFilter = {
    limit: page.page_size,
    offset: (page.page - 1) * page.page_size,
    order,
    project_id: projectID,
    providers,
    sort,
    statuses,
    ...(workIDFilter ? { work_id: workIDFilter } : {})
  };
  const grouping = cleanString(params.get("group_by"));
  const summary = params.get("view") === "summary";
  if (grouping && grouping !== "work") throw runError(400, "invalid_request", "group_by is invalid");
  if (grouping && !summary) {
    throw runError(400, "invalid_request", "group_by=work requires view=summary");
  }
  const groups = grouping ? listRunWorkGroups(database, filter) : null;
  const total = groups?.total ?? countRuns(database, filter);
  return {
    filters: {
      project_id: projectID,
      provider: providers,
      status: statuses,
      work_id: workIDFilter ?? ""
    },
    ...(groups ? { group_by: "work" } : {}),
    items: groups?.items ?? (summary ? listRunItems(database, filter) : listRuns(database, filter).map(publicRun)),
    page: page.page,
    page_size: page.page_size,
    sort: { field: sort, order },
    total,
    total_pages: total === 0 ? 0 : Math.ceil(total / page.page_size)
  };
}

export function publicRun<T extends RunDetail | Omit<RunDetail, "attempts">>(run: T): Omit<T, "legacy"> {
  const { legacy: _legacy, ...publicValue } = run;
  return publicValue;
}

export function requireRun(context: ReadApiContext, id: RunID, database = context.database): RunDetail {
  const run = getRun(database, id);
  if (!run) throw runError(404, "run_not_found", "Run not found");
  return run;
}

export function canonicalWorkID(value: string): WorkID {
  if (!/^xw:work:issues:[1-9][0-9]*$/.test(value)) {
    throw runError(400, "invalid_work_id", "Work id is invalid");
  }
  return value as WorkID;
}

export function pageInput(params: URLSearchParams): PageInput {
  return {
    page: positiveIntegerParam(params.get("page"), "page", 1),
    page_size: positiveIntegerParam(params.get("page_size"), "page_size", DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE)
  };
}

export function positiveIntegerParam(value: string | null, field: string, fallback: number, maximum?: number): number {
  const raw = cleanString(value);
  if (raw === "") return fallback;
  if (!/^[0-9]+$/.test(raw)) throw runError(400, "invalid_request", `${field} must be a positive integer`);
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw runError(400, "invalid_request", `${field} must be a positive integer`);
  }
  if (maximum !== undefined && parsed > maximum) {
    throw runError(400, "invalid_request", `${field} must not exceed ${maximum}`);
  }
  return parsed;
}

export function enumParams<const T extends readonly string[]>(params: URLSearchParams, key: string, values: T): T[number][] {
  const requested = stringParams(params, key);
  if (requested.some((value) => !values.includes(value as T[number]))) {
    throw runError(400, "invalid_request", `${key} is invalid`);
  }
  return requested as T[number][];
}

export function enumParam<const T extends readonly string[]>(
  value: string | null,
  values: T,
  fallback: T[number],
  field: string
): T[number] {
  const requested = cleanString(value);
  if (requested === "") return fallback;
  if (!values.includes(requested as T[number])) throw runError(400, "invalid_request", `${field} is invalid`);
  return requested as T[number];
}

export async function runResponse(write: () => unknown | Promise<unknown>, slowListRequest?: Request): Promise<Response> {
  const startedAt = performance.now();
  let response: Response;
  try {
    const output = await write();
    response = output instanceof Response ? output : json(output);
  } catch (error) {
    response = runErrorResponse(error);
  }
  if (slowListRequest) {
    const entry = slowRunListLogEntry(slowListRequest, performance.now() - startedAt, response.status);
    if (entry) console.warn(JSON.stringify(entry));
  }
  return response;
}

export class RunHttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "RunHttpError";
  }
}

export function runError(status: number, code: string, message: string): RunHttpError {
  return new RunHttpError(status, code, message);
}

export function runErrorResponse(error: unknown): Response {
  if (error instanceof RunHttpError) {
    return json({ code: error.code, message: error.message }, { status: error.status });
  }
  if (error instanceof RunCommandConflictError) {
    return json({ code: "run_event_conflict", message: "Run audit event conflicts with another command" }, { status: 409 });
  }
  if (error instanceof RunCommandValidationError) {
    return json({ code: "run_precondition_failed", message: error.message }, { status: 409 });
  }
  return json({ code: "internal_error", message: "Internal server error" }, { status: 500 });
}

export async function interruptRun(
  context: ReadApiContext,
  run: RunDetail,
  body: Record<string, unknown>
): Promise<Response | Record<string, unknown>> {
  assertKeys(body, ["audit", "expected_attempt_revision", "expected_revision"]);
  const attempt = latestAttempt(run);
  const expectedRevision = revisionInput(body.expected_revision, "expected_revision");
  const expectedAttemptRevision = revisionInput(body.expected_attempt_revision, "expected_attempt_revision");
  const audit = auditInput(body.audit);
  const provider = controlProvider(context, attempt, "interrupt", run.project_id);
  const sessionID = requiredControlRef(attempt.provider_ref.session_ref, "interrupt requires provider session ref");
  const turnID = requiredControlRef(attempt.provider_ref.turn_ref, "interrupt requires provider turn ref");
  const prepared = prepareRunInterrupt(context.database, {
    attempt_id: attempt.id,
    audit,
    expected_attempt_revision: expectedAttemptRevision,
    expected_revision: expectedRevision,
    issue_run_id: run.legacy.id,
    provider_ref: {
      invocation_ref: attempt.provider_ref.invocation_ref || run.legacy.id,
      provider: provider.id,
      session_ref: sessionID,
      turn_ref: turnID
    },
    run_id: run.id
  });
  if (!prepared.should_invoke) return replayResponse(context, run.id, "interrupt", audit.event_id, prepared);
  try {
    await provider.interrupt?.({
      reason: `run_http:${audit.event_id}`,
      session: { provider: provider.id, sessionId: sessionID, turnId: turnID }
    });
  } catch (error) {
    failRunInterrupt(context.database, audit.event_id, sanitizedError(error));
    throw runError(502, "provider_control_failed", "Provider interrupt failed");
  }
  completeRunInterrupt(context.database, audit.event_id);
  return mutationResponse(context, run.id, {
    action: "interrupt",
    audit_event_id: audit.event_id,
    replayed: false
  });
}

export async function resumeRun(
  context: ReadApiContext,
  run: RunDetail,
  body: Record<string, unknown>,
  options: { observe?: boolean } = {}
): Promise<Response | Record<string, unknown>> {
  assertKeys(body, ["audit", "expected_attempt_revision", "expected_revision", "prompt"]);
  const attempt = latestAttempt(run);
  const expectedRevision = revisionInput(body.expected_revision, "expected_revision");
  const expectedAttemptRevision = revisionInput(body.expected_attempt_revision, "expected_attempt_revision");
  const prompt = requiredString(body.prompt, "prompt");
  const audit = auditInput(body.audit);
  const provider = controlProvider(context, attempt, "resume_session", run.project_id);
  const sessionID = requiredControlRef(attempt.provider_ref.session_ref, "resume requires provider session ref");
  const prepared = prepareResume(context, run, audit, expectedRevision, expectedAttemptRevision, provider, sessionID);
  if (!prepared.should_invoke) return replayResponse(context, run.id, "resume", audit.event_id, prepared);
  const input = options.observe
    ? withSessionPolicy(provider, sessionMessageInput(context, { key: `${provider.id}:${sessionID}`, provider: provider.id, sessionId: sessionID }, { prompt }), "recovery")
    : { prompt, sessionId: sessionID };
  await sendPreparedResume(context, run, audit.event_id, provider, input, Boolean(options.observe));
  return mutationResponse(context, run.id, {
    action: "resume",
    audit_event_id: audit.event_id,
    replayed: false
  });
}

export async function continueInterruptedSession(
  context: ReadApiContext, run: RunDetail, provider: ExecutorProvider, input: SessionMessageInput
): Promise<SessionMessageResult> {
  const attempt = latestAttempt(run);
  if (attempt.status !== "interrupted") throw runError(409, "run_control_conflict", bt("b.http.work.runApi.1"));
  const eventID = `session-continue:${crypto.randomUUID()}`;
  const audit = auditInput({
    actor: { kind: "user", id: "session-composer" }, event_id: eventID, correlation_id: eventID,
    occurred_at: new Date().toISOString(), reason: "user continues interrupted Run from its session"
  });
  prepareResume(context, run, audit, run.revision, attempt.revision, provider, input.sessionId);
  return sendPreparedResume(context, run, eventID, provider, input, true);
}

function prepareResume(
  context: ReadApiContext, run: RunDetail, audit: ReturnType<typeof auditInput>,
  expectedRevision: number, expectedAttemptRevision: number, provider: ExecutorProvider, sessionID: string
) {
  const attempt = latestAttempt(run);
  const original = findLifecycleEvents(context.database, audit.event_id, RUN_LIFECYCLE_EVENT_TYPES.intent)[0];
  const recovery = original ? original.payload.operation === "recovery" : attempt.status === "interrupted";
  return prepareRunAttempt(context.database, {
    audit,
    expected_attempt_revision: expectedAttemptRevision,
    expected_revision: expectedRevision,
    issue_run_id: run.legacy.id,
    kind: recovery ? "recovery" : "resume",
    previous_attempt_terminal: {
      reason: recovery ? "user continues interrupted provider session" : "previous provider turn completed before authenticated Run resume",
      source_ref: `run-http:${audit.event_id}:precondition`,
      status: recovery ? "interrupted" : "succeeded"
    },
    provider_ref: { provider: provider.id, session_ref: sessionID },
    run_id: run.id
  });
}

async function sendPreparedResume(
  context: ReadApiContext, run: RunDetail, eventID: string, provider: ExecutorProvider,
  providerInput: SessionMessageInput, observe: boolean
): Promise<SessionMessageResult> {
  const sessionID = providerInput.sessionId;
  let sink: ReturnType<typeof reattachProviderEventSink> | undefined;
  const buffered: ProviderEvent[] = [];
  const onEvent = (event: ProviderEvent) => {
    if (sink) {
      sink.push(event);
      void sink.flush().catch(error => context.bus?.publish({
        type: "app.run_observation_failed", payload: JSON.stringify({ run_id: run.id, error: sanitizedError(error).message })
      }));
    } else {
      if (buffered.length >= 2000) buffered.shift();
      buffered.push(event);
    }
  };
  let providerSessionID: string;
  let turnID: string;
  try {
    const result = await provider.sendSessionMessage?.({ ...providerInput, ...(observe ? { onEvent } : {}) }) as SessionMessageResult;
    if (result.provider !== provider.id) throw new Error("Provider resume returned a different provider");
    providerSessionID = cleanString(result.provider_session_id) || cleanString(result.sessionId) || sessionID;
    if (providerSessionID !== sessionID) throw new Error("Provider resume returned a different session");
    turnID = requiredString(result.turn_id, "provider turn id");
  } catch (error) {
    failRunAttemptStart(context.database, eventID, sanitizedError(error));
    throw runError(502, "provider_control_failed", "Provider resume failed");
  }
  completeRunAttemptStart(context.database, eventID, {
    invocation_ref: `${provider.id}:${providerSessionID}:${turnID}`,
    provider_session_id: providerSessionID,
    provider_turn_id: turnID
  });
  persistResumeRuntime(context, run, eventID, provider.id, providerSessionID, turnID, providerInput);
  if (observe) {
    sink = reattachProviderEventSink({
      ...providerInput, database: context.database, bus: context.bus,
      issueId: issueIDFromWorkID(run.work_id), issueRunId: run.legacy.id, projectId: run.project_id
    });
    for (const event of buffered) sink.push(event);
    await sink.flush();
  }
  return { provider: provider.id, provider_session_id: providerSessionID, sessionId: providerSessionID, turn_id: turnID };
}

export function replayResponse(
  context: ReadApiContext,
  runIDValue: RunID,
  action: RunAction,
  eventID: string,
  prepared: PreparedProviderMutation
): Response | Record<string, unknown> {
  if (!prepared.completed) {
    return json({
      code: "run_control_pending",
      message: "Run control intent is pending provider outcome and will not be invoked twice",
      mutation: { action, audit_event_id: eventID, pending: true, replayed: true },
      run: requireRun(context, runIDValue)
    }, { status: 202 });
  }
  return mutationResponse(context, runIDValue, {
    action,
    audit_event_id: eventID,
    replayed: true
  });
}

export function mutationResponse(
  context: ReadApiContext,
  id: RunID,
  mutation: Record<string, unknown>
): Record<string, unknown> {
  return {
    mutation: { applied: true, ...mutation },
    run: publicRun(requireRun(context, id))
  };
}

export function persistResumeRuntime(
  context: ReadApiContext,
  run: RunDetail,
  eventID: string,
  provider: ExecutorProviderId,
  sessionID: string,
  turnID: string,
  input: SessionMessageInput
): void {
  const issueID = issueIDFromWorkID(run.work_id);
  updateIssueRuntime(context.database, issueID, {
    issue_run_id: run.legacy.id,
    metadata: { run_http_event_id: eventID, run_http_resume: true },
    provider,
    provider_session_id: sessionID,
    provider_turn_id: turnID
  });
  upsertAgentSession(context.database, {
    issue_id: issueID,
    project_id: run.project_id,
    provider,
    provider_session_id: sessionID,
    raw_ref: { ...runtimeRawRef(input, turnID, provider), run_http_event_id: eventID },
    status: "running"
  });
}

export function controlProvider(
  context: ReadApiContext,
  attempt: RunAttemptView,
  capability: "interrupt" | "resume_session",
  projectID: string
): ExecutorProvider {
  const providerID = attempt.provider_ref.provider;
  if (!isExecutorProviderId(providerID)) {
    throw runError(409, "provider_control_unavailable", `Provider ${providerID} is not controllable`);
  }
  const provider = providersForProjectID(context.database, context.providers, projectID)?.[providerID];
  const supported = capability === "interrupt" ? provider?.interrupt : provider?.sendSessionMessage;
  if (!provider || !supported || !provider.capabilities.includes(capability)) {
    throw runError(409, "provider_control_unavailable", `Provider ${providerID} does not support ${capability}`);
  }
  return provider;
}

export function requiredControlRef(value: unknown, message: string): string {
  const text = cleanString(value);
  if (!text) throw runError(409, "provider_control_unavailable", message);
  return text;
}

export function kickProject(context: ReadApiContext, projectID: string): void {
  const project = getProject(context.database, projectID);
  if (!project || project.auto_run !== 1) return;
  startProjectLoop({
    bus: context.bus,
    database: context.database,
    providers: context.providers
  }, project.id);
}

export function sanitizedError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(redactSensitiveText(message));
}

export function registerRunRoutes(router: Router, context: ReadApiContext): void {
  router.get("/api/runs/:id/turns/:turnId/detail", async request => {
    const url = new URL(request.url);
    return json(await runTurnDetail(context, requireRun(context, runID(request)), decodeURIComponent(url.pathname.split("/")[5]!), url.searchParams.get("session_id") || undefined), { headers: { "cache-control": "no-store" } });
  });
  router.get("/api/runs", (request) => runResponse(() => listResponse(context, request), request));
  router.get("/api/runs/:id", (request) => runResponse(() => detailResponse(context, request)));
  router.get("/api/runs/:id/transcript", (request) => runResponse(() => transcriptResponse(context, request)));
  router.post("/api/runs/:id/actions/:action", async (request) => runResponse(async () => {
    const run = requireRun(context, runID(request));
    const action = actionInput(request);
    const body = await objectBody(request);
    if (action === "interrupt") return interruptRun(context, run, body);
    if (action === "resume") return resumeRun(context, run, body);
    return retryRun(context, run, body);
  }));
}

export function retryRun(
  context: ReadApiContext,
  run: RunDetail,
  body: Record<string, unknown>
): Response | Record<string, unknown> {
  assertKeys(body, ["audit", "expected_revision"]);
  const expectedRevision = revisionInput(body.expected_revision, "expected_revision");
  const audit = auditInput(body.audit);
  const latest = latestAttempt(run);
  const operation = run.status && ["succeeded", "failed", "cancelled"].includes(run.status)
    ? "retry"
    : latest.status === "interrupted" ? "supersede" : "retry";
  const result = requestNewRun(context.database, {
    audit,
    expected_revision: expectedRevision,
    issue_run_id: run.legacy.id,
    operation,
    run_id: run.id
  });
  if (!result.applied) {
    return json({
      code: "run_precondition_failed",
      message: "Run retry rejected",
      mutation: { action: "retry", audit_event_id: audit.event_id, operation },
      violations: result.violations
    }, { status: 409 });
  }
  kickProject(context, run.project_id);
  return mutationResponse(context, run.id, {
    action: "retry",
    audit_event_id: audit.event_id,
    operation,
    replayed: result.replayed,
    requested_sequence: result.requested_sequence
  });
}
