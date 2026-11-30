import type { ProviderEvent } from "../providers/types.ts";
import { normalizedRunEvent } from "../providers/runEvents.ts";
import { objectValue } from "../util/values.ts";
import { createIssueLogPersistence as legacyPersistence } from "./issueLogBuffer.ts";

export const ISSUE_LOG_CHUNK_EVENT_LIMIT = 64;

export const ISSUE_LOG_CHUNK_TEXT_BYTES = 32 * 1024;

export const ISSUE_LOG_DELTA_ROWS_PER_METHOD = 64;

export const ISSUE_LOG_DELTA_TEXT_BYTES_PER_METHOD = 2 * 1024 * 1024;

export const ISSUE_LOG_SAMPLE_ROWS_PER_METHOD = 64;

export const ISSUE_LOG_LIFECYCLE_ROWS_PER_TYPE = 256;

export const ISSUE_LOG_PROTECTED_ROWS_PER_METHOD = 1024;

export const ISSUE_LOG_BUDGET_MARKER_METHOD = "runner/issueLogBudget/truncated";

export const TOOL_OBSERVATION_SCHEMA_VERSION = "xw.tool-observation.v1" as const;

export const RUN_COST_OBSERVATION_SCHEMA_VERSION = "xw.run-cost-observation.v1" as const;

export const CHUNK_IDLE_FLUSH_MS = 100;

export const SAMPLE_IDLE_FLUSH_MS = 2_000;

export const TOOL_COMMAND_BYTES = 4 * 1024;

export const TOOL_CWD_BYTES = 1_000;

export const TOOL_OUTPUT_BYTES = 1_200;

export const SAMPLE_INTERVALS = new Map<string, number>([
  ["turn/diff/updated", 16],
  ["thread/tokenUsage/updated", 20],
  ["turn/plan/updated", 10],
  ["turn/taskProgress/updated", 10]
]);

export const CHUNK_METHODS = new Set([
  "item/agentMessage/delta",
  "item/commandExecution/outputDelta",
  "item/fileChange/outputDelta"
]);

export type EventWriter = (event: ProviderEvent) => void;

export type PendingChunk = {
  bytes: number;
  count: number;
  event: ProviderEvent;
  key: string;
  method: string;
  text: string;
};

export type PendingSample = { event: ProviderEvent; fingerprint: string; sequence: number };

export type SampleState = {
  interval: number;
  lastPersistedFingerprint: string;
  pending?: PendingSample;
  persisted: number;
  seen: number;
};

export type DeltaBudget = { omittedBytes: number; omittedEvents: number; rows: number; textBytes: number };

export type SampleBudget = { omittedEvents: number; rows: number };

export type DirectBudget = { markerWritten: boolean; omittedEvents: number; rows: number };

export type IssueLogPersistence = {
  flush(): void;
  push(event: ProviderEvent): void;
};

export type IssueLogMode = "debug" | "normal";

export function codexFactEvent(event: ProviderEvent): ProviderEvent | undefined {
  const normalized = event.runEvent;
  const method = event.raw?.method ?? normalized?.source.method ?? "";
  const terminal = normalized?.terminal || method === "turn/completed" || event.type === "done";
  const error = normalized?.kind === "error" || event.type === "error" || ["error", "protocol/error"].includes(method);
  if (!terminal && !error && !normalized?.cost &&
      !["approval_requested", "approval_resolved"].includes(normalized?.kind ?? "")) return undefined;
  const runEvent = normalized ?? normalizedRunEvent({
    provider: event.provider, session: event.session, method,
    kind: error ? "error" : "completed", terminal,
    outcome: error ? "failed" : ["interrupted", "cancelled"].includes(event.status ?? "") ? "interrupted"
      : event.status === "failed" ? "failed" : "succeeded"
  });
  return { provider: event.provider, type: event.type, session: event.session,
    status: event.status, error: event.error, text: event.text, command: event.command, path: event.path,
    raw: { method }, runEvent };
}

export function rawObject(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      return objectValue(JSON.parse(value));
    } catch {
      return {};
    }
  }
  return objectValue(value);
}

export function compactObject(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== "" && item !== undefined));
}

export function boundedUtf8(value: string, byteLimit: number): string {
  const bytes = Buffer.from(value);
  if (bytes.byteLength <= byteLimit) return value;
  let end = Math.max(0, byteLimit);
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString("utf8");
}

export function chunkKey(event: ProviderEvent): string {
  const method = event.raw?.method ?? "";
  if (!CHUNK_METHODS.has(method) || typeof event.text !== "string") return "";
  return JSON.stringify([
    event.provider,
    event.type,
    method,
    event.session?.sessionId ?? "",
    event.session?.turnId ?? "",
    event.command ?? "",
    event.path ?? ""
  ]);
}

export function sampleKey(event: ProviderEvent): string {
  return JSON.stringify([
    event.provider,
    event.raw?.method ?? "",
    event.session?.sessionId ?? "",
    event.session?.turnId ?? ""
  ]);
}

export function eventFingerprint(event: ProviderEvent): string {
  return JSON.stringify([
    event.type,
    event.raw?.method ?? "",
    event.raw?.payload ?? null,
    event.payload ?? null,
    event.text ?? "",
    event.status ?? "",
    event.error ?? ""
  ]);
}

export function isTerminalEvent(event: ProviderEvent): boolean {
  const method = event.raw?.method ?? "";
  return event.type === "done" || event.type === "error" ||
    method === "turn/completed" || method === "error" || method === "protocol/error";
}

/** Keep the legacy observation projection in memory while persisting only Codex facts. */
export function createIssueLogPersistence(write: EventWriter, options: {
  mode?: IssueLogMode;
  onObservation?: EventWriter;
  preserveLegacyCodex?: () => boolean;
} = {}): IssueLogPersistence {
  const debug = process.env.XUANWU_RUN_LOG_DEBUG === "1";
  let cost: ProviderEvent | undefined;
  const legacy = legacyPersistence(event => {
    options.onObservation?.(event);
    if (event.provider !== "codex" || (!debug && options.preserveLegacyCodex?.())) write(event);
  }, options);
  const diagnostic = debug ? legacyPersistence(write, { mode: "debug" }) : undefined;
  const flushCost = () => {
    if (cost) write(cost);
    cost = undefined;
  };
  return {
    push(event) {
      legacy.push(event);
      if (event.provider !== "codex") return;
      if (diagnostic) { diagnostic.push(event); return; }
      if (options.preserveLegacyCodex?.()) return;
      const fact = codexFactEvent(event);
      if (!fact) return;
      if (fact.runEvent?.cost && !fact.runEvent.terminal) { cost = structuredClone(fact); return; }
      flushCost();
      write(fact);
    },
    flush() { legacy.flush(); diagnostic?.flush(); flushCost(); }
  };
}
