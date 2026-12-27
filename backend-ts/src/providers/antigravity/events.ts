import { normalizedRunEvent, providerEventSourceRef, providerRunCost } from "../runEvents.ts";
import type { ProviderEvent, SessionRef } from "../types.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString, objectValue } from "../../util/values.ts";
import { agyToolCall, agyToolCommand, agyToolPaths, PROVIDER } from "./permissions.ts";

/** 本地等不及先收了尾之后，它那一轮后来真的结束了。 */
export const AGY_PROMPT_SETTLED = "antigravity/prompt_settled";

export type AgyToolState = {
  call: ReturnType<typeof agyToolCall>;
  locations?: unknown;
  startedAt: number;
};

export function agySession(sessionId: string, turnId = ""): SessionRef | undefined {
  const id = cleanString(sessionId);
  if (!id) return undefined;
  return { provider: PROVIDER, sessionId: id, ...(cleanString(turnId) ? { turnId: cleanString(turnId) } : {}) };
}

export function agyContentText(value: unknown): string {
  const content = objectValue(value);
  if (cleanString(content.type) === "text") return typeof content.text === "string" ? content.text : "";
  if (Array.isArray(value)) return value.map(agyContentText).join("");
  return "";
}

export function agyToolOutput(update: Record<string, unknown>): { exitCode?: number; output: string } {
  const rawOutput = objectValue(update.rawOutput);
  const exitCode = typeof rawOutput.exit_code === "number" ? rawOutput.exit_code : undefined;
  let output = typeof rawOutput.output === "string" ? rawOutput.output : "";
  if (!output && Array.isArray(update.content)) {
    output = update.content.map((entry) => agyContentText(objectValue(entry).content)).filter(Boolean).join("\n");
  }
  return { ...(exitCode === undefined ? {} : { exitCode }), output: redactSensitiveText(output) };
}

/** agy 的 run_command 输出带 Created/Completed 头，展示时只留命令输出本体。 */
export function agyCommandOutputBody(output: string): string {
  const marker = output.indexOf("Command output:\n");
  if (marker >= 0) return output.slice(marker + "Command output:\n".length).replace(/\r\n/g, "\n");
  if (/No output from the command\.\s*$/.test(output)) return "";
  return output;
}

export function agyMessageDeltaEvent(text: string, session: SessionRef | undefined): ProviderEvent {
  return {
    provider: PROVIDER,
    raw: { method: "item/agentMessage/delta" },
    runEvent: normalizedRunEvent({ kind: "progress", method: "item/agentMessage/delta", outcome: "running", provider: PROVIDER, session }),
    session,
    text,
    type: "provider.message"
  };
}

/** 增量只给实时界面看，不落库；一段话说完补一条整的，执行日志、验收和收尾标记都读它。 */
export function agyMessageCompletedEvent(id: string, text: string, session: SessionRef | undefined): ProviderEvent {
  return {
    provider: PROVIDER,
    raw: { method: "item/completed", payload: JSON.stringify({ item: { id, type: "agentMessage" } }) },
    runEvent: normalizedRunEvent({ kind: "progress", method: "item/completed", outcome: "running", provider: PROVIDER, session }),
    session,
    text: redactSensitiveText(text),
    type: "raw"
  };
}

export function agyTranscriptToolItem(
  state: AgyToolState,
  update: Record<string, unknown>,
  cwd: string,
  durationMs?: number
): Record<string, unknown> {
  const status = cleanString(update.status) === "failed" ? "failed" : "completed";
  const { exitCode, output } = agyToolOutput(update);
  const call = state.call;
  const id = call.toolCallId || crypto.randomUUID();
  if (call.kind === "execute") {
    const command = redactSensitiveText(agyToolCommand(call));
    return {
      aggregatedOutput: agyCommandOutputBody(output),
      command,
      cwd: cleanString(call.args.Cwd ?? call.args.cwd) || cwd || ".",
      ...(durationMs === undefined ? {} : { durationMs }),
      exitCode: exitCode ?? (status === "failed" ? 1 : 0),
      id,
      status,
      type: "commandExecution"
    };
  }
  if (["edit", "delete", "move"].includes(call.kind)) {
    const paths = agyToolPaths(call, state.locations ?? update.locations);
    return {
      changes: paths.map((path) => ({ path: redactSensitiveText(path), kind: call.kind === "delete" ? "delete" : "update" })),
      id,
      status,
      type: "fileChange"
    };
  }
  return {
    id,
    type: "custom_tool_call",
    name: call.name,
    input: redactSensitiveText(JSON.stringify(call.args)).slice(0, 4000),
    status,
    ...(output ? { output: output.slice(0, 8000) } : {})
  };
}

export function agyToolCompletedEvent(item: Record<string, unknown>, session: SessionRef | undefined): ProviderEvent {
  return {
    ...(item.type === "commandExecution" ? { command: String(item.command ?? "") } : {}),
    payload: item,
    provider: PROVIDER,
    raw: { method: "item/completed", payload: JSON.stringify({ item }) },
    runEvent: normalizedRunEvent({ kind: "progress", method: "item/completed", outcome: "running", provider: PROVIDER, session }),
    session,
    status: String(item.status ?? "completed"),
    ...(typeof item.aggregatedOutput === "string" ? { text: item.aggregatedOutput } : {}),
    type: "tool"
  };
}

export function agyUsageCost(usageValue: unknown, session: SessionRef | undefined) {
  const usage = objectValue(usageValue);
  const input = numeric(usage.inputTokens);
  const output = numeric(usage.outputTokens);
  return providerRunCost({
    sourceRef: providerEventSourceRef(PROVIDER, "session/prompt", session),
    usage: {
      cached_input_tokens: numeric(usage.cachedReadTokens),
      input_tokens: input,
      output_tokens: output,
      reasoning_output_tokens: numeric(usage.thoughtTokens),
      total_tokens: input === undefined || output === undefined ? undefined : input + output
    }
  });
}

export function agyCompletedEvent(session: SessionRef | undefined, usage: unknown, stopReason: string): ProviderEvent {
  const cost = agyUsageCost(usage, session);
  return {
    provider: PROVIDER,
    raw: { method: "session/prompt/completed", payload: { stop_reason: stopReason } },
    runEvent: normalizedRunEvent({
      ...(cost ? { cost } : {}),
      kind: "completed",
      metadata: { stop_reason: stopReason },
      method: "session/prompt/completed",
      outcome: "succeeded",
      provider: PROVIDER,
      session
    }),
    session,
    status: "completed",
    type: "provider.completed"
  };
}

export function agyErrorEvent(message: string, session: SessionRef | undefined, method: string, retryable = false): ProviderEvent {
  const text = redactSensitiveText(message);
  return {
    error: text,
    provider: PROVIDER,
    raw: { method },
    runEvent: normalizedRunEvent({ kind: "error", method, outcome: "failed", provider: PROVIDER, retryable, session }),
    session,
    status: "failed",
    type: "provider.error"
  };
}

export function agyInterruptedEvent(session: SessionRef | undefined, reason: string): ProviderEvent {
  return {
    provider: PROVIDER,
    raw: { method: "antigravity/control/interrupted" },
    runEvent: normalizedRunEvent({ kind: "error", method: "antigravity/control/interrupted", outcome: "interrupted", provider: PROVIDER, session }),
    session,
    status: "interrupted",
    text: redactSensitiveText(reason),
    type: "interrupted"
  };
}

export function classifyAgyFailure(message: string): { retryable: boolean } {
  return { retryable: /timeout|timed out|network|temporar|unavailable|overload|rate.?limit|429|5\d\d|exited/i.test(message) };
}

function numeric(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
