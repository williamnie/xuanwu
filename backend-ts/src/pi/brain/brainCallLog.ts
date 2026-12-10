/**
 * R1：每次直接模型调用留一条记录（pi_action_events，event_type = brain.model_call）。
 * 分拣额外按 run 关联响应诊断，不记提示词与输出正文。记录失败只告警，绝不影响调用本身。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent, listPiActionEvents } from "../../db/repositories/pi/actions.ts";
import type { ProviderResponse } from "@earendil-works/pi-ai";
import { redactSensitiveText } from "../../util/redact.ts";
import type { BrainPurpose } from "./brainPurposes.ts";

export const BRAIN_MODEL_CALL_EVENT = "brain.model_call";

function triageActionId(runId: number): string {
  return `brain:inbox_triage:run:${runId}`;
}

export function listTriageModelCalls(db: RunnerDatabase, runId: number) {
  return listPiActionEvents(db, { actionId: triageActionId(runId), eventType: BRAIN_MODEL_CALL_EVENT })
    .map(event => ({ ...JSON.parse(event.payload_json), created_at: event.created_at, error: event.error }));
}

function identifier(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(value) ? value : undefined;
}

export function httpResponseLog({ status, headers }: ProviderResponse) {
  return {
    status,
    request_id: identifier(headers["x-request-id"] ?? headers["request-id"]),
    organization: identifier(headers["openai-organization"]),
    project: identifier(headers["openai-project"]),
    retry_after: headers["retry-after"]?.slice(0, 64)
  };
}

// Pi includes the OpenAI error object in its formatted HTTP error when available.
// Preserve only the machine-readable fields, including when they follow a long message.
export function providerErrorFields(detail = "") {
  const start = detail.indexOf("{");
  if (start >= 0) {
    try {
      const body = JSON.parse(detail.slice(start));
      const error = body?.error ?? body;
      return { provider_code: identifier(error?.code), provider_type: identifier(error?.type) };
    } catch { /* Some providers return plain text or truncated JSON. */ }
  }
  // The Responses adapter renders stream error codes as "Error Code <code>: ..."
  // or "<code>: ...". Accept the latter only for machine-style codes.
  const streamCode = /^(?:Error Code ([\w.-]+)|([a-z]+(?:_[a-z0-9]+)+)): /.exec(detail);
  return { provider_code: identifier(streamCode?.[1] ?? streamCode?.[2]) };
}

export type TriageCallLog = {
  triage_run_id: number;
  attempt: number;
  http_responses: ReturnType<typeof httpResponseLog>[];
  stop_reason?: string;
  provider_code?: string;
  provider_type?: string;
};

export type BrainCallRecord = {
  purpose: BrainPurpose;
  model: string;
  status: "ok" | "failed";
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  /** 缓存读写和估算花费（服务商有报价时）；用来看哪种用途没吃到缓存。 */
  usage?: { cache_read_tokens: number; cache_write_tokens: number; cost_usd: number };
  error?: string;
  triage?: TriageCallLog;
};

export function recordBrainCall(db: RunnerDatabase, record: BrainCallRecord): void {
  try {
    createPiActionEvent(db, {
      action_id: record.triage ? triageActionId(record.triage.triage_run_id) : `brain:${record.purpose}:${crypto.randomUUID()}`,
      actor: "pi_brain",
      event_type: BRAIN_MODEL_CALL_EVENT,
      decision: record.status,
      reason: record.purpose,
      payload_json: JSON.stringify({
        purpose: record.purpose,
        model: record.model,
        status: record.status,
        duration_ms: record.durationMs,
        input_tokens: record.inputTokens ?? 0,
        output_tokens: record.outputTokens ?? 0,
        ...record.usage,
        ...record.triage
      }),
      error: record.error ? redactSensitiveText(record.error).slice(0, 200) : ""
    });
  } catch (error) {
    console.warn("[brain] failed to record model call:", error instanceof Error ? error.message : error);
  }
}
