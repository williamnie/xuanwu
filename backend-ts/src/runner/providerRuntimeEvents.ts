import { type RunnerIssueExecutionInput, LIVE_PROVIDER_PAYLOAD_MAX_BYTES, issueLogMode, persistRunnerOutcomeMarker, processRuntimeEvent } from "./providerRuntime.ts";
import { cleanString } from "../util/values.ts";
import type { ProviderEvent, ProviderRunResult, SessionRef } from "../providers/types.ts";
import type { AppEvent, EventBus } from "../events/bus.ts";
import { parseProviderOutcomeMarker, reconcileProviderOutcome } from "./providerOutcome.ts";
import { makeDomainID } from "../xuanwu/coreDomainContracts.ts";
import { makeRunAttemptID } from "../domain/run/contracts.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { projectNormalizedRunEvent } from "../db/repositories/runAttemptEvents.ts";
import { updateIssueRuntime } from "../db/repositories/issueRuns.ts";
import { recordIssueLogEventAsync, RUNTIME_EVIDENCE_CORRELATION_CONTRACT, type RuntimeEvidenceCorrelation } from "../db/repositories/issueEvents.ts";
import { getAgentSession, upsertAgentSession } from "../db/repositories/agentSessions.ts";
import { recordExecutorMemoryCitations } from "../pi/memory/runMemoryContext.ts";
import { createBoundedPersistenceQueue } from "./boundedPersistenceQueue.ts";
import { createIssueLogPersistence } from "./issueLogPersistence.ts";
import { redactSensitiveText } from "../util/redact.ts";
import { upsertAgentTurn, type AgentTurn } from "../db/repositories/agentTurns.ts";
import { createCodexAgentTurns } from "./codexAgentTurns.ts";
import { persistTurnTelemetry, releaseTurnTelemetry, usesCodexTelemetry } from "../db/repositories/codexRunTelemetry.ts";
import type { TurnTelemetry } from "../db/repositories/runTelemetryModel.ts";
import { observeLiveRunEntries, releaseLiveRunEntries } from "../app/liveRunEntries.ts";
import { createCodexProgressRecorder, type ProgressWrite } from "./codexProgressRecorder.ts";

export function publishIssueLog(
  input: RunnerIssueExecutionInput,
  event: ProviderEvent,
  persisted: { created_at: string; id: number; payload: string; type: string }
): void {
  input.bus?.publish(compactAppEvent({
    id: persisted.id,
    type: persisted.type,
    issueId: input.issueId,
    projectId: input.projectId,
    provider: event.provider,
    threadId: event.session?.sessionId,
    turnId: event.session?.turnId,
    agent_event_type: event.type,
    raw_method: event.raw?.method,
    raw_payload: rawPayloadText(event.raw?.payload),
    command: event.command,
    path: event.path,
    status: event.status,
    text: event.text,
    error: event.error,
    payload: persisted.payload,
    created_at: persisted.created_at
  }));
}

export function compactAppEvent(event: AppEvent): AppEvent {
  return Object.fromEntries(
    Object.entries(event).filter(([, value]) => value !== undefined && value !== "")
  ) as AppEvent;
}

export function rawPayloadText(value: unknown): string | undefined {
  if (value === undefined || value === "") return undefined;
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function runtimeMetadata(
  input: RunnerIssueExecutionInput,
  metadata: Record<string, string>
): Record<string, unknown> {
  const serviceTier = cleanString(input.serviceTier);
  return {
    ...metadata,
    resolved_settings: {
      approval_policy: cleanString(input.approvalPolicy),
      model: cleanString(input.model),
      reasoning_effort: cleanString(input.reasoningEffort),
      sandbox: cleanString(input.sandbox),
      service_tier: serviceTier,
      service_tier_source: cleanString(input.serviceTierSource) || (serviceTier ? "unknown" : "standard")
    },
    ...(input.policy ? {
      requested_execution_policy: input.policy.requested,
      resolved_execution_policy: {
        contract: input.policy.contract,
        effects: input.policy.effects,
        isolation: input.policy.isolation,
        native_summary: input.policy.nativeSummary,
        proof: input.policy.proof
      },
      provider_policy_capability_revision: input.executionPolicyCapabilityRevision ?? "",
      provider_version: input.executionPolicyProviderVersion ?? "",
      transport: input.executionPolicyTransport ?? "",
      resolution_source: input.executionPolicyResolutionSource ?? (input.executionPolicyRequest ? "explicit" : "legacy"),
      classifier_authority: input.policy.proof.some((proof) => proof.kind === "adapter-callback") ? "host" : "provider",
      proof_strength: [...new Set(input.policy.proof.map((proof) => proof.strength))],
      warnings: input.policy.warnings
    } : {}),
    ...(serviceTier === "" ? {} : {
      service_tier: serviceTier,
      service_tier_source: cleanString(input.serviceTierSource) || "unknown"
    })
  };
}

export function persistRuntimeResult(
  input: RunnerIssueExecutionInput,
  provider: string,
  result: ProviderRunResult,
  activeRunID: string,
  attempt: number
): void {
  if (!input.database || !result.session) return;
  persistRuntime({
    db: input.database, input, provider, session: result.session,
    status: resultSessionStatus(input.database, provider, result.session),
    metadata: runtimeMetadata(input, { run_id: result.runId }),
    attempt, issueRunId: activeRunID || openIssueRunID(input.database, input.issueId)
  });
}

export async function persistRuntimeEvent(
  input: RunnerIssueExecutionInput,
  event: ProviderEvent,
  activeRunID: string,
  activeAttempt: number
): Promise<void> {
  if (!input.database) return;
  const persisted = await recordIssueLogEventAsync(
    input.database,
    input.issueId,
    event,
    runtimeEvidenceCorrelation(event, activeRunID, activeAttempt)
  );
  publishIssueLog(input, event, persisted);
  projectNormalizedRunEvent(input.database, activeRunID, event.runEvent, persisted.id);
}

export function runtimeEvidenceCorrelation(
  event: ProviderEvent,
  issueRunID: string,
  attempt: number
): RuntimeEvidenceCorrelation | undefined {
  if (!issueRunID || attempt <= 0) return undefined;
  const runID = makeDomainID("run", "issue_runs", issueRunID);
  return {
    attempt_id: makeRunAttemptID(runID, attempt),
    contract: RUNTIME_EVIDENCE_CORRELATION_CONTRACT,
    issue_run_id: issueRunID,
    provider: event.provider,
    provider_session_id: event.session?.sessionId ?? "",
    provider_turn_id: event.session?.turnId ?? "",
    run_id: runID
  };
}

export function resultSessionStatus(db: RunnerDatabase, provider: string, session: SessionRef): string {
  const sessionID = session.sessionId.trim();
  if (sessionID === "") return "";
  const existing = getAgentSession(db, `${provider}:${sessionID}`);
  return existing?.status ? "" : "running";
}

export function eventSessionStatus(event: ProviderEvent): string {
  const method = event.raw?.method ?? "";
  const terminal = event.runEvent?.terminal === true ? event.runEvent.outcome : "";
  if (terminal === "succeeded") return event.status || "completed";
  if (terminal === "interrupted" || terminal === "cancelled") return "interrupted";
  if (terminal === "failed") return event.status || "failed";
  if (event.type === "provider.session_started" || event.runEvent?.kind === "started") {
    return event.status || "running";
  }
  if (event.type === "turn_started" || method === "turn/started") return event.status || "running";
  if (method === "thread/status/changed") return event.status || "";
  if (method === "turn/completed") return event.status || "completed";
  if (event.type === "done") return event.status || "completed";
  if (event.type === "error") return event.status || "failed";
  return "";
}

export function providerTerminalOutcome(event: ProviderEvent): ReturnType<typeof parseProviderOutcomeMarker> {
  if (event.runEvent?.terminal === true) {
    if (event.runEvent.outcome === "succeeded") return { outcome: "completed", reason: "Provider Turn completed" };
    if (event.runEvent.outcome === "failed") return { outcome: "failed", reason: event.error || event.status || "Provider Turn failed" };
    if (event.runEvent.outcome === "cancelled" || event.runEvent.outcome === "interrupted") {
      // Host interrupt lifecycle owns Run/Attempt cancellation and retry state.
      // Reconciling a provider acknowledgement as a failure races the explicit
      // cancel command and can turn a cancelled Run back into failed.
      return null;
    }
  }
  const method = event.raw?.method ?? "";
  const status = (event.status ?? "").trim().toLowerCase();
  if (event.type === "error") return { outcome: "failed", reason: event.error || status || "Provider error" };
  if (method === "turn/completed" || event.type === "done") {
    return ["failed", "error", "interrupted", "cancelled"].includes(status)
      ? { outcome: "failed", reason: event.error || status }
      : { outcome: "completed", reason: "Provider Turn completed" };
  }
  return null;
}

export type PersistRuntimeInput = {
  db: RunnerDatabase;
  input: RunnerIssueExecutionInput;
  metadata: Record<string, unknown>;
  provider: string;
  session: SessionRef;
  status: string;
  issueRunId: string;
  attempt: number;
};

export function persistRuntime(args: PersistRuntimeInput): void {
  args.db.transaction(() => {
    const latest = args.db.sqlite.query<{ sequence: number; status: string }, [string]>(
      "select sequence, status from run_attempts where issue_run_id=? order by sequence desc limit 1"
    ).get(args.issueRunId);
    if (latest && latest.sequence !== args.attempt) return;
    // 中断后写 issue_runs 的 provider 字段会触发旧投影，把首个 Attempt 改回 running。
    if (latest?.status === "interrupted" && args.status !== "interrupted") return;
    if (latest?.status !== "interrupted") updateIssueRuntime(args.db, args.input.issueId, {
      agent_profile_id: args.input.agentProfileId,
      capability_summary: args.input.capabilitySummary,
      issue_run_id: args.issueRunId,
      metadata: args.metadata,
      provider: args.provider,
      provider_session_id: args.session.sessionId,
      provider_turn_id: args.session.turnId,
      selection_reason: args.input.selectionReason
    });
    if (args.session.sessionId === "") return;
    upsertAgentSession(args.db, {
      agent_role: args.input.agentRole,
      provider: args.provider,
      provider_session_id: args.session.sessionId,
      project_id: args.input.projectId,
      issue_id: args.input.issueId,
      status: args.status,
      raw_ref: { provider_turn_id: args.session.turnId ?? "", ...args.metadata }
    });
  }).immediate();
}

export function openIssueRunID(db: RunnerDatabase | undefined, issueID: number): string {
  if (!db) return "";
  return db.sqlite.query<{ id: string }, [number]>(
    "select id from issue_runs where issue_id=? and ended_at='' order by attempt desc limit 1"
  ).get(issueID)?.id ?? "";
}

/**
 * 重新接上一次已在别处启动的运行（中心重启后，远程节点上的运行仍在继续）：
 * 用与正常执行相同的事件落库与终止收口链路处理后续事件。运行已不是当前尝试时事件被丢弃。
 */
export function reattachProviderEventSink(input: {
  bus?: Pick<EventBus, "publish">;
  database: RunnerDatabase;
  issueId: number;
  issueRunId: string;
  projectId: string;
  cwd?: string;
  policy?: RunnerIssueExecutionInput["policy"];
  model?: string;
  approvalPolicy?: string;
  sandbox?: string;
  reasoningEffort?: string;
  serviceTier?: string;
}): { flush(): Promise<void>; push(event: ProviderEvent): void } {
  const runtimeInput: RunnerIssueExecutionInput = {
    ...input,
    bus: input.bus,
    cwd: input.cwd ?? "",
    database: input.database,
    issueId: input.issueId,
    issueRunId: input.issueRunId,
    projectId: input.projectId,
    prompt: ""
  };
  const sink = providerEventSink(runtimeInput, input.issueRunId, activeAttemptSequence(runtimeInput, input.issueRunId, 0));
  return { flush: () => sink.flush(), push: (event) => sink.push(event) };
}

export function activeAttemptSequence(input: RunnerIssueExecutionInput, runID: string, fallback: number): number {
  return input.database?.sqlite.query<{ sequence: number }, [string]>(
    "select sequence from run_attempts where issue_run_id=? order by sequence desc limit 1"
  ).get(runID)?.sequence ?? fallback;
}

export function providerEventSink(input: RunnerIssueExecutionInput, activeRunID: string, activeAttempt: number) {
  const mode = issueLogMode(input);
  const currentAttempt = () => {
    if (!input.database || !activeRunID) return true;
    const current = input.database.sqlite.query<{ id: string; sequence: number; status: string }, [number]>(`
      select ir.id, ra.sequence, i.status from issues i join issue_runs ir on ir.issue_id=i.id
      join run_attempts ra on ra.issue_run_id=ir.id where i.id=?
      order by ir.attempt desc, ra.sequence desc limit 1
    `).get(input.issueId);
    return current?.status === "in_progress" && current.id === activeRunID && current.sequence === activeAttempt;
  };
  const queue = createBoundedPersistenceQueue<{ kind: "log" | "terminal" | "marker" | "turn" | "progress" | "citation"; serialized: string }>(async (task) => {
    if (!currentAttempt()) return;
    if (task.kind === "progress") {
      if (!input.database) return;
      const progress = JSON.parse(task.serialized) as ProgressWrite;
      input.database.sqlite.run(
        "insert into issue_events (issue_id, type, payload, created_at) values (?, ?, ?, ?)",
        [input.issueId, progress.type, progress.payload, progress.created_at]
      );
      return;
    }
    if (task.kind === "turn") {
      if (input.database) {
        const { row, snapshot } = JSON.parse(task.serialized) as { row: AgentTurn; snapshot?: TurnTelemetry };
        input.database.transaction(() => {
          upsertAgentTurn(input.database!, row);
          if (snapshot) persistTurnTelemetry(input.database!, activeRunID, row.id, snapshot);
        })();
        if (snapshot) releaseTurnTelemetry(input.database, activeRunID, row.id);
        if (row.status !== "running") releaseLiveRunEntries(input.database, activeRunID, row.id);
      }
      return;
    }
    const event = JSON.parse(task.serialized) as ProviderEvent;
    // agy 的整条消息是 raw 事件，引用标记要从整条里认，不能从增量里认。
    const agyMessage = event.provider === "antigravity" && event.type === "raw";
    if ((event.type === "provider.message" || event.type === "text" || agyMessage) && !event.command && event.text && input.database) {
      recordExecutorMemoryCitations(input.database, input.issueId, activeRunID, event.text);
    }
    if (task.kind === "citation") return;
    if (task.kind === "log") {
      await persistRuntimeEvent(input, event, activeRunID, activeAttempt);
    } else if (task.kind === "marker") {
      persistRunnerOutcomeMarker(input, event, activeRunID);
    } else {
      await reconcileTerminalEvent(input, event, activeRunID);
    }
  });
  const enqueue = (kind: "log" | "terminal" | "marker" | "citation", event: ProviderEvent) => {
    try {
      const serialized = JSON.stringify(event);
      queue.push({ kind, serialized }, Buffer.byteLength(serialized));
    } catch (error) {
      // 定时 flush 的写入错误也留给 Run flush 传播，避免未捕获的 timer 异常。
      queue.fail(error);
    }
  };
  const progress = createCodexProgressRecorder(input.database, input.issueId, activeRunID, activeAttempt, mode, task => {
    const serialized = JSON.stringify(task);
    queue.push({ kind: "progress", serialized }, Buffer.byteLength(serialized));
  });
  const persistence = createIssueLogPersistence((event) => {
    enqueue("log", event);
  }, { mode,
    // ADR-0100 #1081 pins already-started pre-migration Runs to their legacy reader.
    preserveLegacyCodex: () => Boolean(input.database && !usesCodexTelemetry(input.database, activeRunID)),
    onObservation(event) {
      if (!currentAttempt()) return;
      progress.observe(event);
      if (input.database) observeLiveRunEntries(input.database, activeRunID, activeAttempt, event);
      if (event.provider === "codex" && !event.command && event.text?.includes("MEMORY_REF:") &&
          (event.type === "provider.message" || event.type === "text")) enqueue("citation", event);
    }
  });
  const accumulateTurn = createCodexAgentTurns(input, activeRunID, activeAttempt, row => {
    const snapshot = row.status === "running" ? undefined : progress.snapshot(row.id);
    const serialized = JSON.stringify({ row, snapshot });
    queue.push({ kind: "turn", serialized }, Buffer.byteLength(serialized));
  });
  let failure = false;
  let sessionObserved = false;
  return {
    async flush() {
      try {
        persistence.flush();
      } finally {
        await queue.flush();
      }
    },
    mode,
    hasFailure: () => failure,
    push(event: ProviderEvent) {
      if (!currentAttempt()) return;
      queue.throwIfFailed();
      if (event.runEvent?.kind === "error") failure = true;
      input.onLog?.(event);
      publishLiveProviderEvent(input, event);
      const persistSession = Boolean(event.session) &&
        (!sessionObserved || eventSessionStatus(event) !== "");
      processRuntimeEvent(input, event, activeRunID, persistSession, activeAttempt);
      if (event.session) sessionObserved = true;
      if (parseProviderOutcomeMarker(event.text)) enqueue("marker", event);
      progress.fact(event);
      persistence.push(event);
      accumulateTurn(event);
      progress.complete(event);
      const terminalOutcome = providerTerminalOutcome(event);
      if (terminalOutcome && input.database) {
        enqueue("terminal", event);
      }
      queue.throwIfFailed();
      input.onRuntimeEvent?.(event);
    }
  };
}

export async function reconcileTerminalEvent(
  input: RunnerIssueExecutionInput,
  event: ProviderEvent,
  activeRunID: string
): Promise<void> {
  const terminalOutcome = providerTerminalOutcome(event);
  if (!input.database || !terminalOutcome) return;
  try {
    await reconcileProviderOutcome({
      bus: input.bus,
      database: input.database,
      issueID: input.issueId,
      issueRunID: activeRunID,
      providerID: event.provider,
      providerTurnID: event.session?.turnId,
      reportedOutcome: parseProviderOutcomeMarker(event.text) ?? terminalOutcome
    });
  } catch (error) {
    input.onLog?.({
      error: redactSensitiveText(error instanceof Error ? error.message : String(error)),
      provider: event.provider,
      raw: { method: "runtime/provider_outcome_reconcile_error" },
      status: "failed",
      type: "error"
    });
  }
}

export function publishLiveProviderEvent(input: RunnerIssueExecutionInput, event: ProviderEvent): void {
  const payload = liveProviderPayload(event);
  input.bus?.publish(compactAppEvent({
    type: "agent.event",
    issueId: input.issueId,
    projectId: input.projectId,
    provider: event.provider,
    threadId: event.session?.sessionId,
    turnId: event.session?.turnId,
    agent_event_type: event.type,
    method: event.raw?.method,
    raw_method: event.raw?.method,
    payload,
    command: event.command,
    path: event.path,
    status: event.status,
    text: event.text,
    error: event.error
  }));
}

export function liveProviderPayload(event: ProviderEvent): string | undefined {
  const value = rawPayloadText(event.raw?.payload) ?? rawPayloadText(event.payload);
  if (!value || Buffer.byteLength(value) > LIVE_PROVIDER_PAYLOAD_MAX_BYTES) return undefined;
  return value;
}
