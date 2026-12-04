import type { ProviderTransport } from "../providers/core/manifest.ts";
import { type ExecutionPolicyRequest, type ProviderPolicyContext, ExecutionPolicyError } from "../providers/core/policyContracts.ts";
import { type ProviderRunInput, type ProviderRunResult, type SessionRef, type ExecutorProviderId, type ProviderEvent, type ExecutorProvider, type ProviderRecoveryInput, isProviderInterruptedError } from "../providers/types.ts";
import type { EventBus } from "../events/bus.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { redactSensitiveText } from "../util/redact.ts";
import { normalizedRunEvent } from "../providers/runEvents.ts";
import { runtimeMetadata, persistRuntime, eventSessionStatus, persistRuntimeResult, providerEventSink, activeAttemptSequence } from "./providerRuntimeEvents.ts";
import { parseProviderOutcomeMarker } from "./providerOutcome.ts";
import type { IssueLogMode } from "./issueLogPersistence.ts";
import { signalProviderTerminalEvent } from "./providerTerminalSignals.ts";
import { syncProviderApprovalRequest } from "./providerApprovalRequests.ts";
import { issueTimestamp } from "../db/repositories/issueCreate.ts";
import { getIssue } from "../db/repositories/issues.ts";
import { recordIssueEvent } from "../db/repositories/issueEvents.ts";
import { resolveExecutionPolicy } from "../providers/core/policyResolution.ts";
import { translateLegacyExecutionPolicy } from "../providers/core/legacyExecutionPolicy.ts";
import { updateIssueRuntime, mustGetCurrentOpenIssueRun } from "../db/repositories/issueRuns.ts";
import { appendRunPromptMarker } from "../domain/run/runPromptMarker.ts";
import { buildIssuePrompt } from "./projectLoop.ts";
import { getProject } from "../db/repositories/projects.ts";
import { cleanString } from "../util/values.ts";
import { appendRunMemoryPrompt } from "../pi/memory/runMemoryContext.ts";
import { pickProjectNotes } from "../pi/memory/projectNotePick.ts";
export { reattachProviderEventSink } from "./providerRuntimeEvents.ts";

export const LIVE_PROVIDER_PAYLOAD_MAX_BYTES = 64 * 1024;

export type RunnerIssueExecutionInput = Omit<ProviderRunInput, "onEvent"> & {
  agentProfileId?: string;
  agentRole?: string;
  bus?: Pick<EventBus, "publish">;
  capabilitySummary?: string;
  database?: RunnerDatabase;
  onLog?: ProviderRunInput["onEvent"];
  onProjectSlotReleased?: (projectID: string) => void;
  onRunComplete?: (output: ProviderRuntimeComplete) => void;
  onRunStart?: (input: ProviderRuntimeStart) => void;
  onRuntimeEvent?: ProviderRunInput["onEvent"];
  selectionReason?: string;
  executionPolicyRequest?: ExecutionPolicyRequest;
  executionPolicyCapabilityRevision?: string;
  executionPolicyResolutionSource?: "default" | "legacy" | "profile" | "project" | "session" | "explicit";
  executionPolicyProviderVersion?: string;
  executionPolicyTransport?: ProviderTransport;
  executionSource?: ProviderPolicyContext["source"];
  issueRunId?: string;
};

export type RunnerIssueRecoveryInput = RunnerIssueExecutionInput & { session: SessionRef; freshSessionPrompt?: string };

export type ProviderRuntimeStart = {
  issueId: number;
  metadata: { cwd: string };
  projectId: string;
  provider: string;
};

export type ProviderRuntimeComplete = Omit<ProviderRuntimeStart, "metadata"> & ProviderRunResult;

export function providerRunErrorEvent(provider: ExecutorProviderId, error: unknown): ProviderEvent {
  const message = redactSensitiveText(error instanceof Error ? error.message : String(error));
  return {
    error: message,
    provider,
    raw: { method: "provider/run_error", payload: message },
    runEvent: normalizedRunEvent({ kind: "error", method: "provider/run_error", outcome: "failed", provider }),
    status: "failed",
    type: "error"
  };
}

export function policyResolutionErrorEvent(provider: ExecutorProviderId, code: string, message: string): ProviderEvent {
  return {
    error: message,
    provider,
    raw: { method: "execution-policy/resolve_error", payload: { code, message } },
    runEvent: normalizedRunEvent({
      kind: "error",
      method: "execution-policy/resolve_error",
      outcome: "failed",
      provider
    }),
    status: "configuration_error",
    type: "error"
  };
}

export function persistRunnerOutcomeMarker(
  input: RunnerIssueExecutionInput,
  event: ProviderEvent,
  activeRunID: string
): void {
  if (!input.database) return;
  const outcome = parseProviderOutcomeMarker(event.text);
  if (!outcome) return;
  recordIssueEvent(input.database, input.issueId, "issue.runner_outcome", {
    issue_run_id: activeRunID,
    outcome: outcome.outcome,
    provider: event.provider,
    provider_session_id: event.session?.sessionId ?? "",
    provider_turn_id: event.session?.turnId ?? "",
    reason: outcome.reason
  });
}

export function resetDebugIssueLogMode(
  input: RunnerIssueExecutionInput,
  mode: IssueLogMode,
  provider: ExecutorProviderId
): void {
  if (!input.database || mode !== "debug") return;
  try {
    const timestamp = issueTimestamp();
    input.database.sqlite.run(
      "update issues set issue_log_mode='normal', updated_at=? where id=? and issue_log_mode='debug'",
      [timestamp, input.issueId]
    );
  } catch (error) {
    input.onLog?.({
      error: redactSensitiveText(error instanceof Error ? error.message : String(error)),
      provider,
      raw: { method: "runtime/debug_log_mode_reset_error" },
      status: "failed",
      type: "error"
    });
  }
}

export function issueLogMode(input: RunnerIssueExecutionInput): IssueLogMode {
  if (!input.database) return "normal";
  return getIssue(input.database, input.issueId)?.issue_log_mode ?? "normal";
}

export function processRuntimeEvent(
  input: RunnerIssueExecutionInput,
  event: ProviderEvent,
  activeRunID: string,
  persistSession: boolean,
  activeAttempt: number
): void {
  if (!input.database) return;
  syncProviderApprovalRequest(input, event, activeRunID);
  if (event.session && persistSession) {
    persistRuntime({
      db: input.database, input, provider: event.session.provider, session: event.session,
      status: eventSessionStatus(event),
      metadata: runtimeMetadata(input, { source: "provider_event" }),
      issueRunId: activeRunID, attempt: activeAttempt
    });
  }
  signalProviderTerminalEvent({
    activeRunID,
    database: input.database,
    event,
    issueID: input.issueId,
    projectID: input.projectId
  });
}

export function providerInput(input: RunnerIssueExecutionInput, onEvent: ProviderRunInput["onEvent"]): ProviderRunInput {
  return {
    issueId: input.issueId,
    projectId: input.projectId,
    cwd: input.cwd,
    images: input.images,
    prompt: input.prompt,
    model: input.model,
    reasoningEffort: input.reasoningEffort,
    serviceTier: input.serviceTier,
    serviceTierSource: input.serviceTierSource,
    approvalPolicy: input.approvalPolicy,
    sandbox: input.sandbox,
    policy: input.policy,
    ...(input.skillPackages?.length ? { skillPackages: input.skillPackages } : {}),
    onEvent
  };
}

export function withResolvedExecutionPolicy(
  provider: Pick<ExecutorProvider, "id" | "manifest" | "policyAdapter" | "runtimeStatus">,
  input: RunnerIssueExecutionInput,
  activeRunID: string,
  source: ProviderPolicyContext["source"]
): RunnerIssueExecutionInput {
  if (input.policy) return input;
  const capabilities = provider.manifest?.executionPolicy;
  if (!capabilities || !provider.policyAdapter) return input;
  const translated = input.executionPolicyRequest
    ? { policy: input.executionPolicyRequest, warnings: [] as string[] }
    : translateLegacyExecutionPolicy({
      scope: "project",
      sandbox: input.sandbox,
      approvalPolicy: input.approvalPolicy
    });
  if (!translated.policy) return input;
  const runtime = provider.runtimeStatus?.();
  const transport = selectedProviderTransport(provider);
  const providerVersion = runtime?.version ?? "";
  const policy = resolveExecutionPolicy(translated.policy, {
    cwd: input.cwd,
    invocationRef: activeRunID || `issue:${input.issueId}:pending`,
    projectId: input.projectId,
    providerId: provider.manifest!.id,
    providerVersion,
    source,
    transport
  }, capabilities, provider.policyAdapter);
  if (translated.warnings.length > 0) {
    policy.warnings = [...new Set([...policy.warnings, ...translated.warnings])];
  }
  return {
    ...input,
    executionPolicyRequest: translated.policy,
    executionPolicyCapabilityRevision: capabilities.contract,
    executionPolicyProviderVersion: providerVersion,
    executionPolicyTransport: transport,
    policy
  };
}

export async function resolveRuntimePolicyOrPersist(
  provider: Pick<ExecutorProvider, "id" | "manifest" | "policyAdapter" | "runtimeStatus">,
  input: RunnerIssueExecutionInput,
  activeRunID: string,
  activeAttempt: number,
  source: ProviderPolicyContext["source"]
): Promise<RunnerIssueExecutionInput> {
  try {
    return withResolvedExecutionPolicy(provider, input, activeRunID, source);
  } catch (error) {
    const code = error instanceof ExecutionPolicyError ? error.code : "policy_resolution_failed";
    const message = redactSensitiveText(error instanceof Error ? error.message : String(error));
    if (input.database) {
      updateIssueRuntime(input.database, input.issueId, {
        agent_profile_id: input.agentProfileId,
        capability_summary: input.capabilitySummary,
        issue_run_id: activeRunID,
        metadata: {
          source: source === "recovery" ? "provider_recovery_policy_error" : "provider_policy_error",
          configuration_error: { code, message },
          requested_execution_policy: input.executionPolicyRequest ?? null,
          provider: provider.id,
          provider_version: input.executionPolicyProviderVersion ?? provider.runtimeStatus?.().version ?? "",
          transport: input.executionPolicyTransport ?? selectedProviderTransport(provider),
          resolution_source: input.executionPolicyResolutionSource ?? (input.executionPolicyRequest ? "explicit" : "legacy")
        },
        provider: provider.id,
        selection_reason: input.selectionReason
      });
    }
    const eventSink = providerEventSink(input, activeRunID, activeAttempt);
    eventSink.push(policyResolutionErrorEvent(provider.id, code, message));
    await eventSink.flush();
    resetDebugIssueLogMode(input, eventSink.mode, provider.id);
    throw error;
  }
}

export function selectedProviderTransport(
  provider: Pick<ExecutorProvider, "manifest" | "runtimeStatus">
): ProviderTransport {
  const transports = provider.manifest?.transports ?? [];
  const mode = provider.runtimeStatus?.().mode?.trim() ?? "";
  const mapped = mode === "cli-fallback" ? "stdio-json" : mode;
  return (transports.includes(mapped as ProviderTransport) ? mapped : transports[0] ?? "sdk") as ProviderTransport;
}

export function providerRecoveryInput(
  input: RunnerIssueRecoveryInput,
  onEvent: ProviderRunInput["onEvent"]
): ProviderRecoveryInput {
  return { ...providerInput(input, onEvent), session: input.session, ...(input.freshSessionPrompt ? { freshSessionPrompt: input.freshSessionPrompt } : {}) };
}

/** 原会话无法续跑时给新会话的完整提示：原始任务在前，本次续跑说明在后。 */
export function recoveryFreshSessionPrompt(db: RunnerDatabase, issueId: number, recoveryPrompt: string): string | undefined {
  const issue = getIssue(db, issueId);
  const project = issue && getProject(db, issue.project_id);
  if (!issue || !project) return undefined;
  return [
    buildIssuePrompt(project, issue, db),
    "",
    "---",
    "原 Provider Session 无法续跑，玄武已为你开启新会话；此前会话的上下文不可用，请以工作区现状（git 状态、已有提交）为准。以下是本次续跑说明：",
    "",
    recoveryPrompt
  ].join("\n");
}

export async function runIssueWithProvider(
  provider: Pick<ExecutorProvider, "capabilities" | "id" | "manifest" | "policyAdapter" | "run" | "runtimeStatus">,
  input: RunnerIssueExecutionInput
): Promise<ProviderRunResult> {
  if (!provider.capabilities.includes("issue_execution")) {
    throw new Error('executor provider missing capability "issue_execution"');
  }
  const providerID = provider.id;
  // 先挑须知再核对 Run：挑的这几十秒里任务可能已被取消。
  if (input.database) await pickProjectNotes(input.database, input.issueId);
  const activeRun = input.database
    ? mustGetCurrentOpenIssueRun(input.database, input.issueId, cleanString(input.issueRunId))
    : undefined;
  input.onRunStart?.({
    provider: providerID,
    issueId: input.issueId,
    projectId: input.projectId,
    metadata: { cwd: input.cwd }
  });
  const activeRunID = activeRun?.id ?? "";
  const resolvedInput = await resolveRuntimePolicyOrPersist(
    provider,
    input,
    activeRunID,
    activeRun?.attempt ?? 0,
    input.executionSource ?? "local-user"
  );
  if (resolvedInput.database) {
    updateIssueRuntime(resolvedInput.database, resolvedInput.issueId, {
      agent_profile_id: resolvedInput.agentProfileId,
      capability_summary: resolvedInput.capabilitySummary,
      issue_run_id: activeRunID,
      metadata: runtimeMetadata(resolvedInput, { source: "provider_start" }),
      provider: providerID,
      selection_reason: resolvedInput.selectionReason
    });
  }
  const attempt = activeAttemptSequence(resolvedInput, activeRunID, activeRun?.attempt ?? 0);
  const eventSink = providerEventSink(resolvedInput, activeRunID, attempt);
  let result: ProviderRunResult;
  try {
    const prompt = appendRunPromptMarker(resolvedInput.database ? appendRunMemoryPrompt(
      resolvedInput.database, input.issueId, activeRunID, input.prompt, "execution"
    ) : input.prompt, activeRunID);
    result = await provider.run(providerInput({ ...resolvedInput, prompt }, eventSink.push));
  } catch (error) {
    if (!isProviderInterruptedError(error) && !eventSink.hasFailure()) {
      eventSink.push(providerRunErrorEvent(providerID, error));
    }
    throw error;
  } finally {
    try {
      await eventSink.flush();
    } finally {
      resetDebugIssueLogMode(resolvedInput, eventSink.mode, providerID);
    }
  }
  persistRuntimeResult(resolvedInput, providerID, result, activeRunID, attempt);
  resolvedInput.onRunComplete?.({
    provider: providerID,
    issueId: input.issueId,
    projectId: input.projectId,
    runId: result.runId,
    session: result.session
  });
  return result;
}

export async function recoverIssueWithProvider(
  provider: Pick<ExecutorProvider, "capabilities" | "id" | "manifest" | "policyAdapter" | "recover" | "runtimeStatus">,
  input: RunnerIssueRecoveryInput
): Promise<ProviderRunResult> {
  if (!provider.capabilities.includes("resume_session") || !provider.recover) {
    throw new Error('executor provider missing capability "resume_session"');
  }
  const providerID = provider.id;
  const activeRun = input.database
    ? mustGetCurrentOpenIssueRun(input.database, input.issueId, cleanString(input.issueRunId))
    : undefined;
  const activeRunID = activeRun?.id ?? "";
  const resolvedInput = await resolveRuntimePolicyOrPersist(
    provider,
    input,
    activeRunID,
    activeRun?.attempt ?? 0,
    "recovery"
  ) as RunnerIssueRecoveryInput;
  if (resolvedInput.database) {
    updateIssueRuntime(resolvedInput.database, resolvedInput.issueId, {
      agent_profile_id: resolvedInput.agentProfileId,
      capability_summary: resolvedInput.capabilitySummary,
      issue_run_id: activeRunID,
      metadata: runtimeMetadata(resolvedInput, { source: "provider_recovery_start" }),
      provider: providerID,
      provider_session_id: resolvedInput.session.sessionId,
      provider_turn_id: resolvedInput.session.turnId ?? "",
      selection_reason: resolvedInput.selectionReason
    });
  }
  const attempt = activeAttemptSequence(resolvedInput, activeRunID, activeRun?.attempt ?? 0);
  const eventSink = providerEventSink(resolvedInput, activeRunID, attempt);
  let result: ProviderRunResult;
  try {
    const prompt = appendRunPromptMarker(resolvedInput.database ? appendRunMemoryPrompt(
      resolvedInput.database, input.issueId, activeRunID, input.prompt, "recovery"
    ) : input.prompt, activeRunID);
    const fallbackPrompt = resolvedInput.freshSessionPrompt
      ?? (resolvedInput.database ? recoveryFreshSessionPrompt(resolvedInput.database, input.issueId, prompt) : undefined);
    const freshSessionPrompt = fallbackPrompt === undefined ? undefined : appendRunPromptMarker(fallbackPrompt, activeRunID);
    result = await provider.recover(providerRecoveryInput({ ...resolvedInput, prompt, ...(freshSessionPrompt ? { freshSessionPrompt } : {}) }, eventSink.push));
  } catch (error) {
    if (!isProviderInterruptedError(error) && !eventSink.hasFailure()) {
      eventSink.push(providerRunErrorEvent(providerID, error));
    }
    throw error;
  } finally {
    try {
      await eventSink.flush();
    } finally {
      resetDebugIssueLogMode(resolvedInput, eventSink.mode, providerID);
    }
  }
  persistRuntimeResult(resolvedInput, providerID, result, activeRunID, attempt);
  return result;
}

export async function persistRecoveredProviderEvents(input: RunnerIssueExecutionInput, events: ProviderEvent[]): Promise<void> {
  const runID = cleanString(input.issueRunId);
  const sink = providerEventSink(input, runID, activeAttemptSequence(input, runID, 1));
  for (const event of events) sink.push(event);
  await sink.flush();
}
