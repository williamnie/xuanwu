// pi-cli-connector.v1 的 source 能力（TD-2 4.3）：常驻 / 定时收取、history、send、断档补拉。
import {
  addIssue, isPositiveInteger, optionalBoolean, validateTemplate, validateTimeoutValue,
  type CliCommandTemplate, type CliManifestValidationIssue
} from "./cliConnectorManifest.ts";
import { isRecord } from "../../util/values.ts";
import type { Issues } from "./connectorManifestV1.ts";

export type SourceMode = "stream" | "poll";
export type SourceChatType = "direct" | "group" | "email_thread" | "other";
export type SourceTier = "triage" | "context_only" | "excluded";
export type SourceCatchUp = "none" | "history" | "cursor";
export type SourceCommandSpec = { command: CliCommandTemplate; timeout_ms?: number };
export type ConnectorSourceSpec = {
  mode: SourceMode; command: CliCommandTemplate;
  interval_ms?: number; timeout_ms?: number; stop_grace_ms?: number;
  default_tier?: Partial<Record<SourceChatType, SourceTier>>;
  history?: SourceCommandSpec; send?: SourceCommandSpec & { idempotent?: boolean };
  /** 按附件 ref 取文件（personal-agent-experience 10.4）：stdin `{ref, out_dir}`，stdout 每个文件一行 `{type:"file", path}` */
  media?: SourceCommandSpec;
  /** 查来源平台的通讯录（personal-agent-experience 10.5）：stdin `{keys}`，stdout `{type:"self"|"person", …}` */
  directory?: SourceCommandSpec;
  catch_up?: SourceCatchUp;
};
export type SourceRuntimeSettings = {
  mode: SourceMode; interval_ms?: number; timeout_ms?: number; stop_grace_ms?: number; catch_up: SourceCatchUp;
};

export const POLL_INTERVAL_MIN_MS = 10_000;
export const POLL_INTERVAL_MAX_MS = 86_400_000;
export const POLL_INTERVAL_DEFAULT_MS = 300_000;
export const STOP_GRACE_MIN_MS = 1_000;
export const STOP_GRACE_MAX_MS = 120_000;
export const STOP_GRACE_DEFAULT_MS = 15_000;

const MODES = new Set<string>(["stream", "poll"]);
const CHAT_TYPES = new Set<string>(["direct", "group", "email_thread", "other"]);
const TIERS = new Set<string>(["triage", "context_only", "excluded"]);
const CATCH_UP = new Set<string>(["none", "history", "cursor"]);
const POLL_ONLY = ["interval_ms", "timeout_ms"] as const;
const STREAM_ONLY = ["stop_grace_ms"] as const;
const NO_INPUT = new Set<string>();

export function validateSource(issues: Issues, value: unknown, maxMs?: number): void {
  if (!isRecord(value)) return addIssue(issues, "source", "must be an object");
  validateTemplate(issues, value.command, "source.command", NO_INPUT);
  if (typeof value.mode !== "string" || !MODES.has(value.mode)) {
    addIssue(issues, "source.mode", "must be stream or poll");
  } else if (value.mode === "poll") {
    rejectFields(issues, value, STREAM_ONLY, "poll");
    validateRange(issues, value.interval_ms, "source.interval_ms", POLL_INTERVAL_MIN_MS, POLL_INTERVAL_MAX_MS);
    validateTimeoutValue(issues, value.timeout_ms, "source.timeout_ms", maxMs);
  } else {
    rejectFields(issues, value, POLL_ONLY, "stream");
    validateRange(issues, value.stop_grace_ms, "source.stop_grace_ms", STOP_GRACE_MIN_MS, STOP_GRACE_MAX_MS);
  }
  validateDefaultTier(issues, value.default_tier);
  validateCommandSpec(issues, value.history, "source.history", maxMs);
  validateCommandSpec(issues, value.send, "source.send", maxMs);
  validateCommandSpec(issues, value.media, "source.media", maxMs);
  validateCommandSpec(issues, value.directory, "source.directory", maxMs);
  if (isRecord(value.send)) optionalBoolean(issues, value.send.idempotent, "source.send.idempotent");
  validateCatchUp(issues, value.catch_up, value.history !== undefined);
}

/** 解析后的运行参数：补齐 TD-2 4.3 规定的默认值，供运行时使用。 */
export function resolveSourceRuntime(source: ConnectorSourceSpec): SourceRuntimeSettings {
  const catch_up = source.catch_up ?? "none";
  if (source.mode === "poll") {
    const settings: SourceRuntimeSettings = { mode: "poll", interval_ms: source.interval_ms ?? POLL_INTERVAL_DEFAULT_MS, catch_up };
    if (source.timeout_ms !== undefined) settings.timeout_ms = source.timeout_ms;
    return settings;
  }
  return { mode: "stream", stop_grace_ms: source.stop_grace_ms ?? STOP_GRACE_DEFAULT_MS, catch_up };
}

function rejectFields(issues: Issues, value: Record<string, unknown>, fields: readonly string[], mode: string): void {
  for (const field of fields) {
    if (value[field] !== undefined) addIssue(issues, `source.${field}`, `not allowed when mode is ${mode}`);
  }
}

function validateRange(issues: Issues, value: unknown, path: string, min: number, max: number): void {
  if (value === undefined) return;
  if (!isPositiveInteger(value) || value < min || value > max) {
    addIssue(issues, path, `must be an integer between ${min} and ${max}`);
  }
}

function validateDefaultTier(issues: Issues, value: unknown): void {
  if (value === undefined) return;
  if (!isRecord(value)) return addIssue(issues, "source.default_tier", "must be an object");
  for (const [chatType, tier] of Object.entries(value)) {
    const path = `source.default_tier.${chatType}`;
    if (!CHAT_TYPES.has(chatType)) addIssue(issues, path, "chat type must be direct, group, email_thread, or other");
    else if (typeof tier !== "string" || !TIERS.has(tier)) addIssue(issues, path, "must be triage, context_only, or excluded");
  }
}

function validateCommandSpec(issues: Issues, value: unknown, path: string, maxMs?: number): void {
  if (value === undefined) return;
  if (!isRecord(value)) return addIssue(issues, path, "must be an object");
  validateTemplate(issues, value.command, `${path}.command`, NO_INPUT);
  validateTimeoutValue(issues, value.timeout_ms, `${path}.timeout_ms`, maxMs);
}

function validateCatchUp(issues: Issues, value: unknown, hasHistory: boolean): void {
  if (value === undefined) return;
  if (typeof value !== "string" || !CATCH_UP.has(value)) {
    return addIssue(issues, "source.catch_up", "must be none, history, or cursor");
  }
  if (value === "history" && !hasHistory) addIssue(issues, "source.catch_up", "history requires source.history");
}
