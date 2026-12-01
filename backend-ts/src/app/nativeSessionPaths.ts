/** 续聊前对本机原生会话的路径核验：目录必须落在允许根下，Codex rollout 必须属于同一会话且确实空闲。 */
import { open, realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { codexSessionRoots, safeCodexRolloutPath } from "../providers/codex/rolloutRecoveryPaths.ts";
import { readDesktopSessionMeta } from "../providers/codex/desktopContinuationMonitor.ts";
import type { SessionTarget } from "./sessionContinuationTypes.ts";
import { bt } from "../i18n/text.ts";

export async function resolveContinuationPath(path: string, roots: string[]): Promise<string> {
  if (!isAbsolute(path)) throw new Error(bt("b.app.nativeSessionPaths.1"));
  const actual = await realpath(path);
  for (const root of roots) {
    const base = await realpath(root).catch(() => "");
    if (!base) continue;
    const rel = relative(base, actual);
    if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)) return actual;
  }
  throw new Error(bt("b.app.nativeSessionPaths.1"));
}

/** Read bounded native metadata/tail; protocol status alone misses another app-server. */
export async function verifyNativeCodex(target: SessionTarget, detail: Record<string, unknown>, home?: string): Promise<boolean> {
  const path = typeof detail.path === "string" ? await realpath(detail.path) : "";
  const roots = await Promise.all(codexSessionRoots(home).map(root => realpath(root).catch(() => root)));
  if (!path || !safeCodexRolloutPath(path, roots)) throw new Error(bt("b.app.nativeSessionPaths.2"));
  const file = await open(path, "r");
  try {
    const before = await file.stat();
    const meta = await readDesktopSessionMeta(file, before.size);
    if (meta.id !== target.session_id || typeof meta.cwd !== "string" || await realpath(meta.cwd) !== await realpath(target.cwd)) throw new Error(bt("b.app.nativeSessionPaths.2"));
    const tail = Buffer.alloc(Math.min(before.size, 256 * 1024));
    const offset = before.size - tail.length;
    await file.read(tail, 0, tail.length, offset);
    const rows = tail.toString().split("\n").slice(offset > 0 ? 1 : 0);
    let active: boolean | undefined;
    for (const line of rows) {
      try {
        const row = JSON.parse(line);
        if (row.type !== "event_msg") continue;
        if (["task_started", "turn_started"].includes(row.payload?.type)) active = true;
        if (["task_complete", "turn_complete", "turn_aborted"].includes(row.payload?.type)) active = false;
      } catch { /* bounded tail may contain an incomplete final line */ }
    }
    const after = await file.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || Date.now() - after.mtimeMs < 2_000) return true;
    if (active === undefined) throw new Error(bt("b.app.nativeSessionPaths.3"));
    return active;
  } finally { await file.close(); }
}
