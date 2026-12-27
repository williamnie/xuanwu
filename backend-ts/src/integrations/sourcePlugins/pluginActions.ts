/**
 * TD-2 第 6 节：插件的一次性命令 history 与 send。
 *
 * history：stdin 写一行请求，stdout 输出 5.1 格式的事件行；按 id 去重写入，标 `origin = history`，
 *   默认只当上下文；断档补拉（7.4）才允许区间内的他人消息标 pending。非 0 退出或超时 = 本次失败。
 * send：stdin 写 `{idempotency_key, reply_target, text, quote_ref}`，stdout 最后一个 receipt 行给出
 *   provider_message_ref。退出码 0 = 已发出；3 = 结果未知；超时 = 结果未知；其他 = 没发出去。
 *   被外部信号杀死（非宿主发起）时进程可能已发出，按结果未知处理；进程没能启动按没发出去处理。
 *
 * 两者都经 PluginHost 起进程（独立进程组、超时走停止序列），内容只经 stdin，不进命令行。
 */
import type { CliCommandTemplate } from "../../pi/intake/cliConnectorManifest.ts";
import type { SourceChatType } from "../../pi/inbox/sourceEvent.ts";
import type { PluginExit, PluginHost } from "./localPluginHost.ts";
import { JsonlSplitter, TailBuffer } from "./pluginLines.ts";
import type { SinkIngestMode, SourceEventSink } from "./sourceEventSink.ts";

export const HISTORY_TIMEOUT_DEFAULT_MS = 30_000;
export const SEND_TIMEOUT_DEFAULT_MS = 30_000;
export const HISTORY_LIMIT_MAX = 100;
export const SEND_TEXT_MAX = 2000;
export const SEND_EXIT_UNKNOWN = 3;
/** 一次性命令超时后的停止宽限 */
export const ACTION_STOP_GRACE_MS = 5_000;
/** 单次 history 最多处理的输出行（limit 上限 100，留余量给状态行等） */
export const HISTORY_MAX_LINES = 1000;

export type HistoryRequest = {
  chat: { key: string; type: SourceChatType; label: string };
  reply_target: Record<string, unknown> | null;
  start: string;
  end: string;
  limit: number;
  require_complete?: boolean;
};

export type HistoryCounts = { stored: number; pending: number; duplicates: number; excluded: number; invalid: number; errors: number };
export type HistoryResult = ({ ok: true } | { ok: false; error: string }) & HistoryCounts;

export type SendRequest = { idempotency_key: string; reply_target: Record<string, unknown>; text: string; quote_ref?: string; reaction?: "OK" };
export type SendOutcome =
  | { kind: "sent"; providerMessageRef: string }
  | { kind: "unknown"; reason: string }
  | { kind: "failed"; reason: string };

/** 插件 send 进程还没起就失败（插件未启用、无 send 能力、设置错误）：肯定没发出去。 */
export class SendNotStarted extends Error {}

export type ActionCommand = { cwd: string; command: CliCommandTemplate; env: Record<string, string>; timeoutMs: number };

type OneShotResult = { exit: PluginExit; timedOut: boolean; stderr: string };

/** 起一个一次性插件进程：写 stdin、逐行回调 stdout、超时走停止序列。 */
export async function runOneShot(
  host: PluginHost, spec: ActionCommand, input: string, onLine: (text: string) => void, signal?: AbortSignal
): Promise<OneShotResult> {
  signal?.throwIfAborted();
  const stderr = new TailBuffer(2048);
  const splitter = new JsonlSplitter({ line: onLine, oversize: () => onLine("") });
  const child = host.launch({
    cwd: spec.cwd, command: spec.command, env: spec.env, keepStdinOpen: false, input,
    onStdout: (chunk) => splitter.push(chunk),
    onStderr: (chunk) => stderr.push(chunk)
  });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; void child.stop(ACTION_STOP_GRACE_MS); }, spec.timeoutMs);
  const cancel = () => { void child.stop(ACTION_STOP_GRACE_MS); };
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  const exit = await child.exited.finally(() => { clearTimeout(timer); signal?.removeEventListener("abort", cancel); });
  splitter.end();
  signal?.throwIfAborted();
  return { exit, timedOut, stderr: stderr.text().trim() };
}

export function historyRequestError(request: HistoryRequest): string {
  if (!request.chat || typeof request.chat.key !== "string" || request.chat.key.trim() === "") return "history request requires chat.key";
  if (!Number.isInteger(request.limit) || request.limit < 1 || request.limit > HISTORY_LIMIT_MAX) return `history limit must be 1..${HISTORY_LIMIT_MAX}`;
  const start = Date.parse(request.start);
  const end = Date.parse(request.end);
  if (Number.isNaN(start) || Number.isNaN(end)) return "history start / end must be ISO times";
  if (start > end) return "history start must not be after end";
  return "";
}

export async function runHistory(
  host: PluginHost, spec: ActionCommand, sink: SourceEventSink, request: HistoryRequest, mode: SinkIngestMode = {}
): Promise<HistoryResult> {
  const counts: HistoryCounts = { stored: 0, pending: 0, duplicates: 0, excluded: 0, invalid: 0, errors: 0 };
  const invalid = historyRequestError(request);
  if (invalid !== "") return { ok: false, error: invalid, ...counts };
  let complete = false;
  let lines = 0;
  const result = await runOneShot(host, spec, `${JSON.stringify(request)}\n`, (text) => {
    if (request.require_complete && text === '{"type":"history_complete"}') { complete = true; return; }
    lines += 1;
    if (lines > HISTORY_MAX_LINES || text === "") { counts.invalid += 1; return; }
    const outcome = sink.handleLine(text, { ...mode, origin: "history" });
    switch (outcome.kind) {
      case "event":
        if (outcome.result.status === "stored") {
          counts.stored += 1;
          if (outcome.result.inboxStatus === "pending") counts.pending += 1;
        } else if (outcome.result.status === "duplicate") counts.duplicates += 1;
        else counts.excluded += 1;
        return;
      case "invalid": counts.invalid += 1; return;
      case "error": counts.errors += 1; return;
      default: return; // history 不处理游标与状态行
    }
  });
  const failure = actionFailure(result, spec.timeoutMs);
  if (failure !== "") return { ok: false, error: failure, ...counts };
  if (counts.errors > 0) return { ok: false, error: `${counts.errors} history events failed to store`, ...counts };
  if (request.require_complete && (!complete || counts.invalid)) return { ok: false, error: "complete history not confirmed", ...counts };
  return { ok: true, ...counts };
}

export function sendRequestError(request: SendRequest): string {
  if (request.idempotency_key.trim() === "") return "send requires idempotency_key";
  if (!request.reply_target || typeof request.reply_target !== "object" || Array.isArray(request.reply_target)) return "send requires reply_target";
  if (request.reaction !== undefined) {
    const { conversationId, messageId } = request.reply_target;
    return request.reaction === "OK" && !request.text && typeof conversationId === "string" && conversationId.trim()
      && typeof messageId === "string" && messageId.trim() ? "" : "invalid reaction target or content";
  }
  if (request.text.trim() === "") return "send text is empty";
  if ([...request.text].length > SEND_TEXT_MAX) return `send text exceeds ${SEND_TEXT_MAX} characters`;
  return "";
}

export async function runSend(host: PluginHost, spec: ActionCommand, request: SendRequest): Promise<SendOutcome> {
  const invalid = sendRequestError(request);
  if (invalid !== "") return { kind: "failed", reason: invalid };
  let receipt = "";
  const stdin = { ...request, quote_ref: request.quote_ref ?? "" };
  const result = await runOneShot(host, spec, `${JSON.stringify(stdin)}\n`, (text) => {
    const ref = receiptRef(text);
    if (ref !== null) receipt = ref;
  });
  const { exit } = result;
  if (result.timedOut) return { kind: "unknown", reason: `send timed out after ${spec.timeoutMs}ms` };
  if (exit.error) return { kind: "failed", reason: `send could not start: ${exit.error}` };
  if (exit.code === 0) return { kind: "sent", providerMessageRef: receipt };
  if (exit.code === SEND_EXIT_UNKNOWN) return { kind: "unknown", reason: withStderr("send exited with code 3 (result unknown)", result.stderr) };
  if (exit.code === null) return { kind: "unknown", reason: `send killed by signal ${exit.signal ?? "unknown"}` };
  return { kind: "failed", reason: withStderr(`send exited with code ${exit.code}`, result.stderr) };
}

function receiptRef(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || parsed.type !== "receipt") return null;
    const ref = parsed.provider_message_ref;
    return typeof ref === "string" ? ref.trim().slice(0, 512) : "";
  } catch {
    return null;
  }
}

function actionFailure(result: OneShotResult, timeoutMs: number): string {
  if (result.timedOut) return `timed out after ${timeoutMs}ms`;
  if (result.exit.error) return `could not start: ${result.exit.error}`;
  if (result.exit.code !== 0) return withStderr(result.exit.signal ? `exited by signal ${result.exit.signal}` : `exited with code ${result.exit.code}`, result.stderr);
  return "";
}

function withStderr(message: string, stderr: string): string {
  const line = stderr.split("\n").filter((item) => item.trim() !== "").pop() ?? "";
  return line ? `${message}: ${line.slice(0, 300)}` : message;
}
