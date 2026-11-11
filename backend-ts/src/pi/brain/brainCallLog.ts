/**
 * R1：每次直接模型调用留一条记录（pi_action_events，event_type = brain.model_call）。
 * 只记用途、模型、数字和状态，不记提示词与输出正文。记录失败只告警，绝不影响调用本身。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import type { BrainPurpose } from "./brainPurposes.ts";

export const BRAIN_MODEL_CALL_EVENT = "brain.model_call";

export type BrainCallRecord = {
  purpose: BrainPurpose;
  model: string;
  status: "ok" | "failed";
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  error?: string;
};

export function recordBrainCall(db: RunnerDatabase, record: BrainCallRecord): void {
  try {
    createPiActionEvent(db, {
      action_id: `brain:${record.purpose}:${crypto.randomUUID()}`,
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
        output_tokens: record.outputTokens ?? 0
      }),
      error: record.error ? redactSensitiveText(record.error).slice(0, 200) : ""
    });
  } catch (error) {
    console.warn("[brain] failed to record model call:", error instanceof Error ? error.message : error);
  }
}
