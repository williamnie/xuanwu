/**
 * TD-1 第 9 节：Jev 预分类（分拣前置）。
 *
 * - 模式：`off`（默认，不调用）/ `shadow`（只标注，照常分拣）/ `skip`（整段闲聊概率 ≥ 阈值时直接写 ignore，
 *   reason=`prefilter_chitchat`，不调用分拣模型）。
 * - 只按整段判断，只跳过闲聊；Jev 判为通知、请求或其他时一律不跳过。
 * - 任何错误（未启用、无凭据、超时、响应非法、分类器抛错）一律放行，照常分拣。
 * - 结果写 `inbox_triage_runs.prefilter_json`，不含消息原文。
 *
 * 分类器通过 `InboxPrefilterClassifier` 注入：运行时用 `createJevChatClassifier` 复用 ADR-XW-0097 的
 * Jev skill 凭据与调用（同一个 MCP 脚本的宿主专用工具 `jev_classify_chat`），测试与回放注入假分类器。
 */
import { createHash } from "node:crypto";
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent } from "../../db/repositories/pi.ts";
import type { McpCapability } from "../../mcp/registry.ts";
import { type McpTransportInvokeRequest, type McpTransportInvokeResult } from "../mcp/mcpTransport.ts";
import { invokeMcpTransportOneShot } from "../mcp/mcpTransportOneShot.ts";
import { assessDataEgress } from "../../security/promptInjectionDefense.ts";
import { registerSecretForRedaction } from "../../security/redactionRegistry.ts";
import { JEV_SKILL_ID, readJevConfig, record } from "../../skills/jev/config.ts";
import { resolveJevCredential } from "../../skills/jev/invoke.ts";
import { jevMcpServer } from "../../skills/jev/registry.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import type { TriageContextMessage } from "./triageContext.ts";

export type InboxPrefilterMode = "off" | "shadow" | "skip";
export const INBOX_PREFILTER_MODES: readonly InboxPrefilterMode[] = ["off", "shadow", "skip"];
export const DEFAULT_PREFILTER_THRESHOLD = 0.9;
export const PREFILTER_SKIP_REASON = "prefilter_chitchat";
export const JEV_CHAT_TOOL_NAME = "jev_classify_chat";
export const JEV_CHAT_KINDS = ["chitchat", "notification", "request", "other"] as const;
export type JevChatKind = typeof JEV_CHAT_KINDS[number];

/** Jev skill 的输入上限（与 `skills/jev-assist/scripts/server.mjs` 的 INPUT_SCHEMA 一致）。 */
export const INPUT_LIMITS = { title: 500, body: 12000, latest_message: 4000 } as const;

export type InboxPrefilterInput = { title: string; body: string; latest_message?: string };

export type InboxPrefilterVerdict =
  | { status: "observed"; model: string; kind: JevChatKind; probabilities: Partial<Record<JevChatKind, number>> }
  | { status: "unavailable"; reason: string; model?: string };

export type InboxPrefilterClassifier = (input: InboxPrefilterInput, signal: AbortSignal) => Promise<InboxPrefilterVerdict>;

export type InboxPrefilterOptions = {
  mode: InboxPrefilterMode;
  /** 闲聊概率阈值，默认 0.9；只在 skip 模式下用于决定是否跳过 */
  threshold?: number;
  classifier?: InboxPrefilterClassifier;
};

/** 写进 `prefilter_json` 的结果，不含消息原文。 */
export type InboxPrefilterResult = {
  mode: InboxPrefilterMode;
  /** off：未调用；observed：拿到分类；unavailable：分类器明确不可用；error：分类器抛错 */
  status: "off" | "observed" | "unavailable" | "error";
  /** 是否跳过分拣模型（只有 skip 模式、拿到分类、判为闲聊且概率达到阈值时为 true） */
  skip: boolean;
  threshold: number;
  model?: string;
  kind?: JevChatKind;
  chitchat?: number;
  reason?: string;
  input_sha256?: string;
  message_count?: number;
  duration_ms?: number;
};

/** 解析设置里的预分类配置；非法值回落到 off，不抛错。 */
export function parseInboxPrefilterConfig(value: unknown): { mode: InboxPrefilterMode; threshold: number } {
  const raw = record(value);
  const mode = INBOX_PREFILTER_MODES.includes(raw.mode as InboxPrefilterMode) ? raw.mode as InboxPrefilterMode : "off";
  return { mode, threshold: normalizeThreshold(raw.threshold) };
}

/** 段内他人消息组成 Jev 输入；本人消息和上文不发送。超长时保留最近的部分。 */
export function prefilterInput(chat: { source: string; chat_type: string }, segment: TriageContextMessage[]): InboxPrefilterInput {
  const lines = segment.filter((item) => item.to_triage).map((item) => redactSensitiveText(item.text.replace(/\s+/g, " ").trim()));
  let body = lines.join("\n");
  if (body.length > INPUT_LIMITS.body) body = body.slice(body.length - INPUT_LIMITS.body);
  const latest = lines.at(-1) ?? "";
  return {
    title: `${chat.source} ${chat.chat_type === "group" ? "group" : "direct"} chat segment`.slice(0, INPUT_LIMITS.title),
    body,
    latest_message: latest.slice(-INPUT_LIMITS.latest_message)
  };
}

const TRIVIAL_CHITCHAT_RE = /^(?:收到啦?|谢谢|多谢|感谢|辛苦了?|不客气|\[(?:表情|动画表情|点赞|微笑|捂脸|玫瑰|抱拳|握手|大笑|偷笑|愉快)\])[！!。.~～,，\s]*$/i;

const PURE_EMOJI_RE = /^(?:(?:\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?(?:\u200D\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?)*)[！!。.~～,，\s]*)+$/u;

/**
 * 本地零成本极简闲聊预筛：仅当整段待分拣消息全部是不含附件、长度 <= 16 且为纯应答/表情（如「收到」「谢谢」「👍」）时跳过大模型。
 * 只要出现任意业务词、问句、链接或附件一律放行，避免误杀。
 */
export function isTrivialChitchatSegment(segment: TriageContextMessage[], lastSelfAt = "", now = new Date()): boolean {
  if (Date.parse(lastSelfAt) >= now.getTime() - 30 * 60_000) return false;
  const pending = segment.filter((item) => item.to_triage);
  if (pending.length === 0) return false;
  return pending.every((item) => {
    if (item.has_attachments) return false;
    const text = item.text.trim();
    return text.length > 0 && text.length <= 16 && (TRIVIAL_CHITCHAT_RE.test(text) || PURE_EMOJI_RE.test(text));
  });
}

/** 跑一次预分类。永不抛错（中断除外）：任何失败都返回 skip=false。 */
export async function runTriagePrefilter(
  chat: { source: string; chat_type: string }, segment: TriageContextMessage[], options: InboxPrefilterOptions | undefined, signal: AbortSignal
): Promise<InboxPrefilterResult> {
  const mode = options?.mode ?? "off";
  const threshold = normalizeThreshold(options?.threshold);
  const messageCount = segment.filter((item) => item.to_triage).length;
  if (mode === "off" || !options?.classifier) return { mode, status: "off", skip: false, threshold, ...(mode === "off" ? {} : { reason: "no_classifier" }) };
  if (messageCount === 0) return { mode, status: "off", skip: false, threshold, reason: "empty_segment" };
  const input = prefilterInput(chat, segment);
  const base = { mode, threshold, message_count: messageCount, input_sha256: sha256(JSON.stringify(input)) };
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  let verdict: InboxPrefilterVerdict;
  try {
    signal.throwIfAborted();
    verdict = await options.classifier(input, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return { ...base, status: "error", skip: false, reason: "classifier_error", duration_ms: elapsed() };
  }
  if (!verdict || verdict.status !== "observed") {
    return { ...base, status: "unavailable", skip: false, reason: safeReason(verdict?.reason), model: verdict?.model, duration_ms: elapsed() };
  }
  const chitchat = probability(verdict.probabilities?.chitchat);
  if (!JEV_CHAT_KINDS.includes(verdict.kind) || chitchat === null) {
    return { ...base, status: "unavailable", skip: false, reason: "invalid_response", model: verdict.model, duration_ms: elapsed() };
  }
  const skip = mode === "skip" && verdict.kind === "chitchat" && chitchat >= threshold;
  return { ...base, status: "observed", skip, model: verdict.model, kind: verdict.kind, chitchat, duration_ms: elapsed() };
}

export type JevHostDependencies = { transport?: (input: McpTransportInvokeRequest) => Promise<McpTransportInvokeResult> };
type JevChatDependencies = JevHostDependencies;

export type JevHostCall = {
  /** 宿主专用工具名（`skills/jev-assist/scripts/server.mjs` 里注册的） */
  tool: string;
  description: string;
  /** 审计里的调用来源 */
  source: string;
  input: InboxPrefilterInput;
  signal: AbortSignal;
};

export type JevHostResult = { status: "succeeded"; output: unknown; model: string } | { status: "unavailable"; reason: string; model: string };

/**
 * 调 Jev 包里的宿主专用工具：复用 Jev skill 的启用开关、凭据（`apiKeyRef` / `apiKeyEnvFile`）、模型和超时配置。
 * 不检查 Agent 的 scope。每次调用写一条 `optional_skill.called` 审计，只记哈希，不记原文。
 * `finish` 让调用方按自己的解析结果补全审计状态。
 */
export async function callJevHostTool(
  db: RunnerDatabase, call: JevHostCall, dependencies: JevHostDependencies,
  parse: (output: unknown, model: string) => { status: "observed" | "unavailable"; reason?: string; model?: string }
): Promise<JevHostResult> {
  const started = performance.now();
  const { config, diagnostic } = readJevConfig(db);
  let inputHash = "";
  const audit = (status: string, reason: string, model: string) => {
    try {
      createPiActionEvent(db, {
        actor: "optional_skill", event_type: "optional_skill.called", action_id: `jev:${crypto.randomUUID()}`,
        payload_json: JSON.stringify({ skill_id: JEV_SKILL_ID, source: call.source, status, reason,
          duration_ms: Math.round(performance.now() - started), model, input_sha256: inputHash }),
        reason
      });
    } catch { /* 审计失败不影响分拣 */ }
  };
  const unavailable = (reason: string): JevHostResult => {
    audit("unavailable", reason, config.model);
    return { status: "unavailable", reason, model: config.model };
  };
  if (diagnostic) return unavailable(diagnostic);
  if (!config.enabled) return unavailable("disabled");
  const server = jevMcpServer(config);
  const reportTool = server?.tools[0];
  if (!server || !reportTool) return unavailable("skill_package_missing");
  const key = await resolveJevCredential(db, config).catch(() => "");
  if (!key) return unavailable("credential_missing");
  registerSecretForRedaction(key);
  const payload = Object.fromEntries(Object.entries(call.input).filter(([, value]) => value !== undefined)
    .map(([name, value]) => [name, redactSensitiveText(String(value)).split(key).join("[redacted]")]));
  if (!assessDataEgress(payload).allowed) return unavailable("sensitive_input");
  inputHash = sha256(JSON.stringify(payload));
  call.signal.throwIfAborted();
  const capability: McpCapability = { ...reportTool, id: `${JEV_SKILL_ID}:tool:${call.tool}`, name: call.tool, description: call.description };
  server.tools = [capability];
  server.capabilities = [capability];
  if (server.transport?.type === "stdio") server.transport.env = { TYPESAFE_API_KEY: key, JEV_MODE: "shadow", JEV_MODEL: config.model,
    JEV_TIMEOUT_MS: String(config.timeoutMs), JEV_MIN_CONFIDENCE: String(config.minConfidence) };
  let result: McpTransportInvokeResult;
  try {
    result = await (dependencies.transport ?? invokeMcpTransportOneShot)({ capability, server, input: payload, operation: "tool.call",
      timeoutMs: config.timeoutMs + 1500, beforeStart: () => !call.signal.aborted });
  } catch {
    return unavailable("credential_or_service_unavailable");
  }
  if (result.status !== "succeeded") return unavailable(result.status === "timeout" ? "timeout" : "invalid_response");
  const parsed = parse(result.output, config.model);
  audit(parsed.status, parsed.status === "observed" ? "observed" : parsed.reason ?? "invalid_response", parsed.model || config.model);
  return parsed.status === "observed"
    ? { status: "succeeded", output: result.output, model: parsed.model || config.model }
    : { status: "unavailable", reason: parsed.reason ?? "invalid_response", model: parsed.model || config.model };
}

/** 运行时闲聊分类器：调同一 MCP 脚本的 `jev_classify_chat`。是否外发由 Inbox 的预分类模式（默认 off）单独决定。 */
export function createJevChatClassifier(db: RunnerDatabase, dependencies: JevChatDependencies = {}): InboxPrefilterClassifier {
  return async (input, signal) => {
    let verdict: InboxPrefilterVerdict | undefined;
    const result = await callJevHostTool(db, { tool: JEV_CHAT_TOOL_NAME, description: "Host-only Inbox prefilter: whether a chat segment is chitchat.",
      source: "inbox_prefilter", input, signal }, dependencies, (output, model) => (verdict = parseJevChatOutput(output, model)));
    if (result.status === "unavailable") return { status: "unavailable", reason: result.reason, model: result.model };
    return verdict!;
  };
}

/** 校验 `jev_classify_chat` 的输出；不合法一律视为不可用。 */
export function parseJevChatOutput(output: unknown, fallbackModel = ""): InboxPrefilterVerdict {
  const value = record(output);
  if (value.status === "unavailable") return { status: "unavailable", reason: safeReason(value.reason), model: fallbackModel };
  const model = typeof value.model === "string" && /^jev-[a-z0-9.-]{1,80}$/.test(value.model) ? value.model : "";
  const answer = record(value.chat_kind);
  const probabilities = record(answer.probabilities);
  const parsed: Partial<Record<JevChatKind, number>> = {};
  for (const kind of JEV_CHAT_KINDS) {
    const p = probability(probabilities[kind]);
    if (p === null) return { status: "unavailable", reason: "invalid_response", model: fallbackModel };
    parsed[kind] = p;
  }
  if (value.status !== "observed" || !model || !JEV_CHAT_KINDS.includes(answer.choice as JevChatKind)) {
    return { status: "unavailable", reason: "invalid_response", model: fallbackModel };
  }
  return { status: "observed", model, kind: answer.choice as JevChatKind, probabilities: parsed };
}

function normalizeThreshold(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0.5 && value <= 1 ? value : DEFAULT_PREFILTER_THRESHOLD;
}

export function probability(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

export function safeReason(value: unknown): string {
  return typeof value === "string" && /^[a-z0-9_]{1,64}$/.test(value) ? value : "unavailable";
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
