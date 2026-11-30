import { constants } from "node:fs";
import { open, realpath, type FileHandle } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { JsonlSplitter } from "../../integrations/sourcePlugins/pluginLines.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { objectValue } from "../../util/values.ts";
import { codexSessionRoots, safeCodexRolloutPath } from "./rolloutRecoveryPaths.ts";

type Target = { session_id: string; cwd: string };
export type DesktopTurnResult = { status: "completed"; text: string } | { status: "failed"; reason: string };
type WaitOptions = { timeoutMs?: number; pollMs?: number; signal?: AbortSignal };
export type DesktopTurnMonitor = {
  wait: (turnId: string, options?: WaitOptions) => Promise<DesktopTurnResult>;
  /** 排队投递拿不到 turn id：认准发送后第一轮里内容相同的用户消息，绑定那一轮。 */
  waitForPrompt: (prompt: string, options?: WaitOptions & { onTurn?: (turnId: string) => void }) => Promise<DesktopTurnResult & { turn_id?: string }>;
};

const CHUNK = 64 * 1024;
const MAX_LINE = 2 * 1024 * 1024;
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const unverified = "无法核验桌面 Codex 的会话记录，消息未发送。请在电脑重新打开原会话，再回手机发送。";
const lostRecord = "消息已送达桌面 Codex，但会话记录已移动或无法读取。请到电脑打开原会话查看结果，避免重复发送。";
const noResult = "消息已送达桌面 Codex，但尚未收到本轮的结束记录。请到电脑查看进度或待处理的授权，确认结果后再继续。";

function failed(reason: string): DesktopTurnResult {
  return { status: "failed", reason };
}

/** 在输入前保存 EOF 与文件身份，以便极短的回复也能从同一条原生记录里找回。 */
export async function prepareDesktopTurnMonitor(target: Target, detail: { path?: unknown }, codexHome?: string): Promise<DesktopTurnMonitor> {
  try {
    if (typeof detail.path !== "string") throw new Error(unverified);
    const path = await realpath(detail.path);
    const roots = await Promise.all(codexSessionRoots(codexHome).map(root => realpath(root).catch(() => root)));
    if (!safeCodexRolloutPath(path, roots)) throw new Error(unverified);
    const file = await open(path, readFlags);
    try {
      const info = await file.stat();
      if (!info.isFile()) throw new Error(unverified);
      const meta = await readDesktopSessionMeta(file, info.size);
      if (meta.id !== target.session_id || typeof meta.cwd !== "string" || await realpath(meta.cwd) !== await realpath(target.cwd)) {
        throw new Error(unverified);
      }
      return {
        wait: (turnId, options) => waitForTurn(path, info.dev, info.ino, info.size, new DesktopTurnReader(turnId), options),
        waitForPrompt: async (prompt, options) => {
          const reader = new DesktopTurnReader("", prompt, options?.onTurn);
          const result = await waitForTurn(path, info.dev, info.ino, info.size, reader, options);
          return reader.turnId ? { ...result, turn_id: reader.turnId } : result;
        }
      };
    } finally { await file.close(); }
  } catch { throw new Error(unverified); }
}

export async function readDesktopSessionMeta(file: FileHandle, size: number): Promise<Record<string, unknown>> {
  // session_meta 会包含 instructions，可超过常见的 32 KiB。只读取第一行并限制内存。
  const parts: Buffer[] = [];
  let offset = 0;
  while (offset < Math.min(size, MAX_LINE)) {
    const chunk = Buffer.allocUnsafe(Math.min(CHUNK, size - offset, MAX_LINE - offset));
    const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
    if (!bytesRead) break;
    offset += bytesRead;
    const bytes = chunk.subarray(0, bytesRead);
    const end = bytes.indexOf(10);
    parts.push(end < 0 ? bytes : bytes.subarray(0, end));
    if (end < 0) continue;
    const row = JSON.parse(Buffer.concat(parts).toString());
    if (row?.type === "session_meta") return objectValue(row.payload);
    break;
  }
  throw new Error(unverified);
}

async function waitForTurn(path: string, dev: number, ino: number, offset: number, reader: DesktopTurnReader, options: WaitOptions = {}): Promise<DesktopTurnResult> {
  if (!reader.turnId && !reader.prompt) return failed(noResult);
  let file: FileHandle | undefined;
  try {
    file = await open(path, readFlags);
    const deadline = Date.now() + (options.timeoutMs ?? 6 * 60 * 60_000);
    const lines = new JsonlSplitter({ line: line => reader.accept(line), oversize() {} }, MAX_LINE);
    const chunk = Buffer.allocUnsafe(CHUNK);
    while (!options.signal?.aborted && Date.now() < deadline) {
      const info = await file.stat();
      if (info.dev !== dev || info.ino !== ino || !info.nlink || info.size < offset) return failed(lostRecord);
      while (offset < info.size && Date.now() < deadline && !options.signal?.aborted) {
        const { bytesRead } = await file.read(chunk, 0, Math.min(CHUNK, info.size - offset), offset);
        if (!bytesRead) return failed(lostRecord);
        offset += bytesRead;
        lines.push(chunk.subarray(0, bytesRead));
        if (reader.result) return reader.result;
      }
      if (!options.signal?.aborted) {
        const delay = Math.min(options.pollMs ?? 1500, Math.max(0, deadline - Date.now()));
        try { await sleep(delay, undefined, { signal: options.signal }); }
        catch (error) { if (!options.signal?.aborted) throw error; }
      }
    }
    return failed(noResult);
  } catch {
    return failed(lostRecord);
  } finally { await file?.close(); }
}

class DesktopTurnReader {
  private currentTurn = "";
  private answer = "";
  result?: DesktopTurnResult;
  constructor(public turnId: string, readonly prompt = "", private readonly onTurn?: (turnId: string) => void) {}

  accept(line: string) {
    if (this.result) return;
    let row;
    try { row = JSON.parse(line); } catch { return; }
    const event = objectValue(row?.payload);
    if (row?.type === "response_item" && this.currentTurn === this.turnId && (!event.turn_id || event.turn_id === this.turnId)) {
      if (event.type === "message" && event.role === "assistant" && event.phase === "final_answer" && Array.isArray(event.content)) {
        this.answer = event.content.filter(item => item?.type === "output_text" && typeof item.text === "string")
          .map(item => item.text).join("\n").slice(-16_000);
      }
      return;
    }
    if (row?.type !== "event_msg") return;
    if (event.type === "task_started" || event.type === "turn_started") {
      this.currentTurn = typeof event.turn_id === "string" ? event.turn_id : "";
      return;
    }
    if (!this.turnId) {
      // 还没认出是哪一轮：只看用户消息，内容与排进去的话一致才绑定。
      const turn = typeof event.turn_id === "string" && event.turn_id ? event.turn_id : this.currentTurn;
      if (event.type === "user_message" && typeof event.message === "string" && event.message.trim() === this.prompt.trim() && turn) {
        this.turnId = turn;
        this.onTurn?.(turn);
      }
      return;
    }
    // 优先使用原生日志携带的 turn_id；老版本部分事件只能根据本文件最近的 task_started 定位。
    if ((event.turn_id ?? this.currentTurn) !== this.turnId) return;
    switch (event.type) {
      case "task_complete":
      case "turn_complete":
        this.result = {
          status: "completed",
          text: redactSensitiveText(typeof event.last_agent_message === "string" && event.last_agent_message ? event.last_agent_message : this.answer).slice(-16_000)
        };
        break;
      case "turn_aborted":
        this.result = failed("这轮对话已在桌面 Codex 中断。请在电脑查看已完成的操作，再回手机说明要继续的内容。");
        break;
      case "error":
        this.result = failed(desktopErrorReason(event));
        break;
    }
  }
}

function desktopErrorReason(event: Record<string, unknown>): string {
  const type = event.codex_error_info;
  const kind = typeof type === "string" ? type : Object.keys(objectValue(type))[0] ?? "";
  if (/usage.?limit|rate.?limit|quota/i.test(kind)) return "Codex 用量已达上限。请在桌面查看额度或重置时间，额度恢复后再继续。";
  if (/unauthorized|authentication/i.test(kind)) return "桌面 Codex 登录已失效。请在电脑重新登录并确认会话可用后，再回手机继续。";
  if (/context.?window/i.test(kind)) return "这段会话超过了模型的上下文长度。请在桌面压缩会话或新开会话后再继续。";
  return "桌面 Codex 在执行这轮对话时出错。请打开电脑上的原会话查看错误和已完成的操作，再回手机继续。";
}
