import { runtimeRawRef } from "./sessionRuntimeSettings.ts";
import { sessionMessageInput } from "./sessionApi.readSession.ts";
import { withSessionPolicy } from "./sessionApi.capableProvider.ts";
import { reattachProviderEventSink } from "../../runner/providerRuntime.events.ts";
import { findLifecycleEvents, RUN_LIFECYCLE_EVENT_TYPES } from "../../domain/run/lifecycleStore.ts";
import type { ProviderEvent } from "../../providers/types.ts";
import { upsertAgentSession } from "../../db/repositories/agentSessions.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { type RunAttemptView, type RunDetail } from "../../db/repositories/runs.ts";
import { updateIssueRuntime } from "../../db/repositories/issueRuns.ts";
import { completeRunAttemptStart, completeRunInterrupt, failRunAttemptStart, failRunInterrupt, prepareRunAttempt, prepareRunInterrupt } from "../../domain/run/service.ts";
import { type PreparedProviderMutation } from "../../domain/run/lifecycleStore.ts";
import { type RunID } from "../../domain/run/contracts.ts";
import { isExecutorProviderId, type ExecutorProvider, type ExecutorProviderId, type SessionMessageInput, type SessionMessageResult } from "../../providers/types.ts";
import { startProjectLoop } from "../../runner/projectLoopManager.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { json } from "../errors.ts";
import type { ReadApiContext } from "../readApiContext.ts";
import { cleanString } from "../../util/values.ts";
import { providersForProjectID } from "../../nodes/remoteExecution.ts";
import { assertKeys, latestAttempt, revisionInput, auditInput, requiredString, issueIDFromWorkID } from "./runApi.transcriptResponse.ts";
import { runError, requireRun, publicRun } from "./runApi.listResponse.ts";
import type { RunAction } from "./runApi.model.ts";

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
  if (attempt.status !== "interrupted") throw runError(409, "run_control_conflict", "当前任务尚未中断，请引导当前回合或等它结束");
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
