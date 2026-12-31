import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { withoutMemoryCitation } from "../../../app/sessionPresentation.ts";
import { JsonlSplitter } from "../../../integrations/sourcePlugins/pluginLines.ts";
import { readDesktopSessionMeta } from "../../../providers/codex/desktopContinuationMonitor.ts";
import { uuidV7DateParts } from "../../../providers/codex/rolloutRecoveryPaths.ts";
import { redactSensitiveText } from "../../../util/redact.ts";
import { cleanString, objectValue } from "../../../util/values.ts";
import { observing } from "../../perception/sessions/bridge.ts";
import { testCommand } from "./changeChecks.ts";

interface Input { home: string; cwd: string; thread: string; since: number; now: number; signal?: AbortSignal; allowed?(path: string): boolean }
interface Answer { at: number; text: string; tested?: true; continued?: boolean }
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const drift = 5_000; // hook 与落盘分属两个进程，先后可能差几秒。

/** 只找原线程。无需把所有受管会话纳入个人会话搜索。 */
async function pathOf(home: string, thread: string, days: string[][]) {
  let path: string | undefined;
  for (const date of days) {
    const dir = join(home, ".codex/sessions", ...date);
    if (await realpath(dir).catch(() => "") !== dir) continue;
    for (const name of await readdir(dir)) {
      if (!name.startsWith("rollout-") || !name.endsWith("-" + thread + ".jsonl")) continue;
      if (path) return; // 不从同一编号的多个文件中猜一个
      path = join(dir, name);
    }
  }
  return path;
}

function passed(item: Record<string, unknown>, cwd: string): boolean {
  if (item.type !== "CommandExecution" || item.status !== "completed" || item.exit_code !== 0) return false;
  const at = cleanString(item.cwd);
  if ((at.startsWith("file:") ? fileURLToPath(at) : at) !== cwd) return false;
  const args = item.command;
  const script = Array.isArray(args) && args.every(s => typeof s === "string")
    ? args.length === 3 && /^(?:\/bin\/|\/usr\/bin\/)?(?:zsh|bash|sh)$/.test(args[0]) && /^-l?c$/.test(args[1])
      ? args[2] : args.every(s => !/\s/.test(s)) ? args.join(" ") : ""
    : cleanString(args);
  // 不能把跳转到其他目录做的检查算在当前项目上。
  return !/(?:^|[\s&])(?:cd\s|--(?:cwd|prefix|dir)\b|-C\b)/.test(script) && testCommand(script);
}

/** 只收人工发起的完整问答，工具输出、过程汇报和上一轮的失败回执都不算。 */
function reader(input: Input, prompt: number, stop: number) {
  const turns: Answer[] = [];
  let active: { id: string; start: number; asked: boolean; tested: boolean; changed: number; continued?: boolean } | undefined, latest = false;
  function line(text: string) {
    if (!/"(?:task_started|item_completed|task_complete|turn_aborted|turn_context|session_meta)"/.test(text)) return;
    const row = JSON.parse(text), data = objectValue(row.payload);
    const at = Date.parse(row.timestamp);
    if (!(at > input.since)) return;
    if (row.type === "session_meta" || (row.type === "turn_context" && data.cwd !== input.cwd)) throw new Error("会话来源或目录变化");
    if (row.type !== "event_msg") return;
    const id = cleanString(data.turn_id);
    if (data.type === "task_started") {
      latest = false;
      const source = objectValue(data.turn_attribution);
      active = id && source.turn_trigger === "composer" && !source.parent_turn_id && !source.initiating_agent_path &&
        (!data.root_turn_id || data.root_turn_id === id) ? { id, start: at, asked: false, tested: false, changed: at } : undefined;
    } else if (active && active.id === id && at >= active.start) {
      if (data.type === "turn_aborted") active = undefined;
      else if (data.type === "item_completed" && data.thread_id === input.thread) {
        const item = objectValue(data.item);
        if (item.type === "UserMessage") {
          active.asked = true;
          const words = Array.isArray(item.content) ? item.content.map(part => cleanString(objectValue(part).text)).join(" ") : "";
          // 只保留是否接着原任务处理，不保存主人的聊天正文。
          active.continued = !observing.test(words) && !/[?？]|(?:能否|可不可以|是否|怎么|怎样|别再|另一[个项])/i.test(words)
            && /(?:继续|接着|接手|续上|按原(?:任务|交代单|要求)|重新跑|复测|重试|补齐|\bcontinue\b|\bresume\b)/i.test(words)
            && !/(?:(?:别|不要|不再|不用)\s*(?:继续|接着|接手|复测|重试|做)|暂停|放下|停掉|取消|忽略|先停|另[一件]|新任务|换个任务|instead|another task)/i.test(words);
        }
        else if (!["Reasoning", "AgentMessage", "Plan"].includes(cleanString(item.type))) {
          // 仅认最后一次操作后的检查，不能拿与最后编辑并发的测试作证。
          const start = typeof data.started_at_ms === "number" ? data.started_at_ms : at;
          active.tested = active.asked && start >= active.changed && start <= at && passed(item, input.cwd);
          if (!active.tested) active.changed = at;
        }
      } else if (data.type === "task_complete") {
        const value = cleanString(data.last_agent_message);
        if (active.asked && value && at <= input.now && at <= stop + drift && (!data.root_turn_id || data.root_turn_id === id)) {
          const answer = redactSensitiveText(withoutMemoryCitation(value));
          if (answer) turns.push({ at, text: answer.slice(-12_000), ...(active.tested ? { tested: true } : {}), ...(active.continued ? { continued: true } : {}) });
          if (turns.length > 32) turns.shift();
          latest = Math.abs(active.start - prompt) <= drift && Math.abs(at - stop) <= drift;
        }
        active = undefined;
      }
    }
  }
  return { line, oversize() { if (active) active.tested = false; }, result: () => latest && turns.length ? { at: stop, turns } : undefined };
}

/** 后续答复只提供查证线索，不能直接当作交付证明。 */
export async function readFinishedSession(input: Input): Promise<{ at: number; turns: Answer[] } | undefined> {
  const { thread, cwd, signal, now, since } = input, dates = uuidV7DateParts(thread);
  if (!dates.length || signal?.aborted || !isAbsolute(cwd) || !(since < now)) return;
  try {
    const home = await realpath(input.home);
    const hook = join(home, ".xuanwu/agent-hooks", "state-codex-" + thread + ".json");
    if (input.allowed && (!input.allowed(cwd) || !input.allowed(hook)) || await realpath(hook) !== hook) return;
    const state = await open(hook, flags);
    let prompt: number, stop: number, inode: number;
    try {
      const info = await state.stat();
      if (!info.isFile() || info.size > 8192) return;
      const data = JSON.parse(await state.readFile("utf8"));
      prompt = Date.parse(data.prompt_at);
      stop = Date.parse(data.stop_at);
      if (data.session_id !== thread || data.cwd !== cwd || !(prompt > since && stop >= prompt && stop <= now)) return;
      inode = info.ino;
    } finally { await state.close(); }

    const path = await pathOf(home, thread, dates);
    if (!path || signal?.aborted || input.allowed && !input.allowed(path) || await realpath(path) !== path) return;
    const file = await open(path, flags);
    try {
      const info = await file.stat();
      if (!info.isFile()) return;
      const meta = await readDesktopSessionMeta(file, info.size);
      // 玄武启动的主线程也有 thread_source=subagent，真正的子代理由 source 和父线程标识区分。
      if (meta.id !== thread || meta.session_id && meta.session_id !== thread || meta.cwd !== cwd ||
          typeof meta.source !== "string" || meta.source === "exec" || meta.parent_thread_id || meta.agent_path) return;
      const scan = reader(input, prompt, stop);
      const lines = new JsonlSplitter(scan, 2 * 1024 * 1024);
      const bytes = Buffer.allocUnsafe(256 * 1024);
      for (let offset = 0; offset < info.size;) {
        if (signal?.aborted) return;
        const { bytesRead } = await file.read(bytes, 0, Math.min(bytes.length, info.size - offset), offset);
        if (!bytesRead) return;
        lines.push(bytes.subarray(0, bytesRead));
        offset += bytesRead;
      }
      lines.end();
      const current = await lstat(path);
      if (current.ino !== info.ino || current.size !== info.size || current.mtimeMs !== info.mtimeMs ||
          (await lstat(hook)).ino !== inode || signal?.aborted) return;
      return scan.result();
    } finally { await file.close(); }
  } catch { return; } // 正在写、已归档或身份无法确认时留到下一次核对。
}
