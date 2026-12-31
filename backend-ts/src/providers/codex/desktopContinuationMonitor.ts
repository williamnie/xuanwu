import { constants } from "node:fs";
import { open, realpath, type FileHandle } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { JsonlSplitter } from "../../integrations/sourcePlugins/pluginLines.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { objectValue } from "../../util/values.ts";
import { codexSessionRoots, safeCodexRolloutPath } from "./rolloutRecoveryPaths.ts";
import { bt } from "../../i18n/text.ts";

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
const unverified = () => (bt("b.providers.codex.desktopContinuationMonitor.1"));
const lostRecord = () => (bt("b.providers.codex.desktopContinuationMonitor.2"));
const noResult = () => (bt("b.providers.codex.desktopContinuationMonitor.3"));

function failed(reason: string): DesktopTurnResult {
  return { status: "failed", reason };
}

/** 在输入前保存 EOF 与文件身份，以便极短的回复也能从同一条原生记录里找回。 */
export async function prepareDesktopTurnMonitor(target: Target, detail: { path?: unknown }, codexHome?: string,
  options?: { readOnlyReview: true }): Promise<DesktopTurnMonitor> {
  try {
    if (typeof detail.path !== "string") throw new Error(unverified());
    const path = await realpath(detail.path);
    const roots = await Promise.all(codexSessionRoots(codexHome).map(root => realpath(root).catch(() => root)));
    if (!safeCodexRolloutPath(path, roots)) throw new Error(unverified());
    const file = await open(path, readFlags);
    try {
      const info = await file.stat();
      if (!info.isFile()) throw new Error(unverified());
      const meta = await readDesktopSessionMeta(file, info.size);
      if (meta.id !== target.session_id || typeof meta.cwd !== "string" || await realpath(meta.cwd) !== await realpath(target.cwd)) {
        throw new Error(unverified());
      }
      const review = options?.readOnlyReview ? new ReviewTrace(target) : undefined;
      if (review) await review.history(file, info.size);
      return {
        wait: (turnId, options) => waitForTurn(path, info.dev, info.ino, info.size, new DesktopTurnReader(turnId, "", undefined, review), options),
        waitForPrompt: async (prompt, options) => {
          const reader = new DesktopTurnReader("", prompt, options?.onTurn, review);
          const result = await waitForTurn(path, info.dev, info.ino, info.size, reader, options);
          return reader.turnId ? { ...result, turn_id: reader.turnId } : result;
        }
      };
    } finally { await file.close(); }
  } catch { throw new Error(unverified()); }
}

/** queue 由原客户端开下一轮，不能指定权限。只接历来都只读的评审，发出后对新一轮再次验证。 */
class ReviewTrace {
  private readonly seen = new Set<string>();
  private active = "";
  private checked = false;
  constructor(private readonly target: Target) {}

  async history(file: FileHandle, size: number) {
    const lines = new JsonlSplitter({ line: text => {
      const row = JSON.parse(text);
      this.check(row.type, objectValue(row.payload));
    }, oversize() { throw new Error(unverified()); } }, MAX_LINE);
    const chunk = Buffer.allocUnsafe(CHUNK);
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await file.read(chunk, 0, Math.min(size - offset, chunk.length), offset);
      if (!bytesRead) throw new Error(unverified());
      offset += bytesRead;
      lines.push(chunk.subarray(0, bytesRead));
      if (offset === size && chunk[bytesRead - 1] !== 10) throw new Error(unverified());
    }
    if (!this.seen.size || this.active || (await file.stat()).size !== size) throw new Error(unverified());
  }

  check(type: string, event: Record<string, unknown>) {
    const invalid = () => { throw new Error(unverified()); };
    if (event.thread_id && event.thread_id !== this.target.session_id) invalid();
    if (type === "turn_context" || type === "event_msg" && event.type === "thread_settings_applied") {
      const context = type === "turn_context", settings = context ? event : objectValue(event.thread_settings);
      const sandbox = objectValue(settings.sandbox_policy), profile = objectValue(settings.permission_profile);
      const fs = objectValue(profile.file_system);
      if (settings.cwd !== this.target.cwd || settings.approval_policy !== "never") invalid();
      if (settings.permission_profile && (profile.type !== "managed" || profile.network !== "restricted" ||
        fs.type !== "restricted" || !Array.isArray(fs.entries) || fs.entries.some(one => one.access !== "read"))) invalid();
      if ((context || settings.sandbox_policy || !settings.permission_profile) &&
        (sandbox.type !== "read-only" || sandbox.network_access === true)) invalid();
      if (context) {
        if (!this.active || event.turn_id !== this.active) invalid();
        this.checked = true;
      }
    }
    if (type !== "event_msg") return;
    if (event.type === "task_started" || event.type === "turn_started") {
      const id = String(event.turn_id ?? "");
      if (this.active || !id || this.seen.has(id)) invalid();
      this.active = id;
      this.seen.add(id);
      this.checked = false;
    }
    if (event.type === "task_complete" || event.type === "turn_complete" || event.type === "turn_aborted") {
      if (!this.active || !this.checked || this.active !== event.turn_id) invalid();
      this.active = "";
    }
  }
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
  throw new Error(unverified());
}

async function waitForTurn(path: string, dev: number, ino: number, offset: number, reader: DesktopTurnReader, options: WaitOptions = {}): Promise<DesktopTurnResult> {
  if (!reader.turnId && !reader.prompt) return failed(noResult());
  let file: FileHandle | undefined;
  try {
    file = await open(path, readFlags);
    const deadline = Date.now() + (options.timeoutMs ?? 6 * 60 * 60_000);
    const lines = new JsonlSplitter({ line: line => reader.accept(line), oversize() { if (reader.review) throw new Error(unverified()); } }, MAX_LINE);
    const chunk = Buffer.allocUnsafe(CHUNK);
    while (!options.signal?.aborted && Date.now() < deadline) {
      const info = await file.stat();
      if (info.dev !== dev || info.ino !== ino || !info.nlink || info.size < offset) return failed(lostRecord());
      while (offset < info.size && Date.now() < deadline && !options.signal?.aborted) {
        const { bytesRead } = await file.read(chunk, 0, Math.min(CHUNK, info.size - offset), offset);
        if (!bytesRead) return failed(lostRecord());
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
    return failed(noResult());
  } catch {
    return failed(lostRecord());
  } finally { await file?.close(); }
}

class DesktopTurnReader {
  private currentTurn = "";
  private answer = "";
  result?: DesktopTurnResult;
  constructor(public turnId: string, readonly prompt = "", private readonly onTurn?: (turnId: string) => void,
    readonly review?: ReviewTrace) {}

  private match(text: string, turn: string) {
    if (this.turnId || !turn || !text || text.trim() !== this.prompt.trim()) return;
    if (this.review && this.currentTurn !== turn) throw new Error(unverified());
    this.turnId = turn;
    this.onTurn?.(turn);
  }

  accept(line: string) {
    if (this.result) return;
    let row;
    try { row = JSON.parse(line); } catch { if (this.review) throw new Error(unverified()); return; }
    const event = objectValue(row?.payload);
    this.review?.check(row.type, event);
    if (row?.type === "response_item") {
      // 新版 Codex rollout 将用户输入写成 response_item(role=user, content[].input_text)，不再写 event_msg.user_message。
      if (!this.turnId && event.type === "message" && event.role === "user") {
        this.match(extractUserText(event.content), resolveUserTurnId(event, this.currentTurn));
        return;
      }
      if (this.turnId && this.currentTurn === this.turnId && resolveUserTurnId(event, this.currentTurn) === this.turnId) {
        if (event.type === "message" && event.role === "assistant" && event.phase === "final_answer" && Array.isArray(event.content)) {
          this.answer = event.content.filter(item => item?.type === "output_text" && typeof item.text === "string")
            .map(item => item.text).join("\n");
        }
      }
      return;
    }
    if (row?.type !== "event_msg") return;
    if (event.type === "task_started" || event.type === "turn_started") {
      this.currentTurn = typeof event.turn_id === "string" ? event.turn_id : "";
      return;
    }
    if (event.type === "item_completed" && this.review && event.turn_id === this.currentTurn) {
      const item = objectValue(event.item);
      if (item.type === "UserMessage") this.match(extractUserText(item.content), this.currentTurn);
      if (this.turnId && this.turnId === this.currentTurn && item.type === "AgentMessage" && item.phase === "final_answer"
        && Array.isArray(item.content)) {
        this.answer = item.content.filter(one => one?.type === "Text" && typeof one.text === "string").map(one => one.text).join("\n");
      }
    }
    if (!this.turnId) {
      // 还没认出是哪一轮：只看用户消息，内容与排进去的话一致才绑定。
      const turn = typeof event.turn_id === "string" && event.turn_id ? event.turn_id : this.currentTurn;
      if (event.type === "user_message" && typeof event.message === "string") this.match(event.message, turn);
      return;
    }
    // 优先使用原生日志携带的 turn_id；老版本部分事件只能根据本文件最近的 task_started 定位。
    if ((event.turn_id ?? this.currentTurn) !== this.turnId) return;
    switch (event.type) {
      case "task_complete":
      case "turn_complete":
        if (this.review) {
          this.result = this.answer.trim() ? { status: "completed", text: redactSensitiveText(this.answer) } : failed(noResult());
          break;
        }
        this.result = {
          status: "completed",
          text: redactSensitiveText(typeof event.last_agent_message === "string" && event.last_agent_message ? event.last_agent_message : this.answer).slice(-16_000)
        };
        break;
      case "turn_aborted":
        this.result = failed(bt("b.providers.codex.desktopContinuationMonitor.4"));
        break;
      case "error":
        this.result = failed(desktopErrorReason(event));
        break;
    }
  }
}

function extractUserText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter(item => (item?.type === "input_text" || item?.type === "text") && typeof item.text === "string")
    .map(item => item.text)
    .join("\n");
}

function resolveUserTurnId(event: Record<string, unknown>, currentTurn: string): string {
  if (typeof event.turn_id === "string" && event.turn_id) return event.turn_id;
  const passthrough = objectValue(event.internal_chat_message_metadata_passthrough);
  if (typeof passthrough.turn_id === "string" && passthrough.turn_id) return passthrough.turn_id;
  return currentTurn;
}

function desktopErrorReason(event: Record<string, unknown>): string {
  const type = event.codex_error_info;
  const kind = typeof type === "string" ? type : Object.keys(objectValue(type))[0] ?? "";
  if (/usage.?limit|rate.?limit|quota/i.test(kind)) return bt("b.providers.codex.desktopContinuationMonitor.5");
  if (/unauthorized|authentication/i.test(kind)) return bt("b.providers.codex.desktopContinuationMonitor.6");
  if (/context.?window/i.test(kind)) return bt("b.providers.codex.desktopContinuationMonitor.7");
  return bt("b.providers.codex.desktopContinuationMonitor.8");
}
