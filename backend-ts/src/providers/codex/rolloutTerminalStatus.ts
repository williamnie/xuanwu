/**
 * 同步读取本机 Codex 原生 rollout jsonl 尾部，判断该会话最后一次轮次是否已明确终止
 * （turn_aborted / task_complete / turn_complete）。用于启动对账和 Supervisor 复读会话时，
 * 避免数据库残留 inProgress 导致误判“旧轮次仍在运行”。
 */
import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { cleanString } from "../../util/values.ts";
import { codexSessionRoots, safeCodexRolloutPath, uuidV7DateParts } from "./rolloutRecoveryPaths.ts";

export type CodexRolloutTerminalStatus = "interrupted" | "completed";

export type ReadCodexRolloutTerminalStatusOptions = {
  codexHome?: string;
  now?: Date;
  quietMs?: number;
  /** 续聊时不要把前一轮的结束记到这一轮。 */
  turnId?: string;
};

const MAX_TAIL_BYTES = 256 * 1024;
const DEFAULT_QUIET_MS = 2_000;

export function readCodexRolloutTerminalStatus(
  providerSessionID: string,
  options: ReadCodexRolloutTerminalStatusOptions = {}
): CodexRolloutTerminalStatus | null {
  const threadID = cleanString(providerSessionID);
  if (!threadID) return null;
  const roots = codexSessionRoots(options.codexHome);
  const path = resolveCodexRolloutPathSync(threadID, roots);
  if (!path || !safeCodexRolloutPath(path, roots)) return null;

  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(path);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size <= 0) return null;
  const nowMs = (options.now ?? new Date()).getTime();
  const quietMs = options.quietMs ?? DEFAULT_QUIET_MS;
  if (nowMs - stat.mtimeMs < quietMs) return null;

  const tailSize = Math.min(stat.size, MAX_TAIL_BYTES);
  const offset = stat.size - tailSize;
  const buf = Buffer.alloc(tailSize);
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    readSync(fd, buf, 0, tailSize, offset);
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }

  const lines = buf.toString("utf8").split(/\r?\n/);
  const rows = offset > 0 ? lines.slice(1) : lines;
  let terminal: CodexRolloutTerminalStatus | null = null;
  let turnId: string | undefined;
  for (const line of rows) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as { type?: string; payload?: { type?: string; turn_id?: string } };
      if (row.type !== "event_msg") continue;
      const ptype = row.payload?.type;
      if (ptype === "task_started" || ptype === "turn_started") {
        turnId = row.payload?.turn_id;
        terminal = null;
        continue;
      }
      const observed = row.payload?.turn_id ?? turnId;
      if (options.turnId && observed && observed !== options.turnId) continue;
      if (ptype === "turn_aborted") terminal = "interrupted";
      else if (ptype === "task_complete" || ptype === "turn_complete") terminal = "completed";
    } catch {
      // 有界尾部可能截断首尾行，忽略单行解析失败
    }
  }
  return terminal;
}

function resolveCodexRolloutPathSync(threadID: string, roots: string[]): string {
  const dateParts = uuidV7DateParts(threadID);
  if (dateParts.length === 0) return "";
  const suffix = `-${threadID}.jsonl`;
  for (const root of roots) {
    for (const parts of dateParts) {
      const directory = join(root, ...parts);
      let entries;
      try {
        entries = readdirSync(directory, { withFileTypes: true });
      } catch {
        continue;
      }
      const matches = entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
        .map((entry) => join(directory, entry.name))
        .sort();
      if (matches.length === 1 && safeCodexRolloutPath(matches[0]!, roots)) {
        return matches[0]!;
      }
    }
  }
  return "";
}
