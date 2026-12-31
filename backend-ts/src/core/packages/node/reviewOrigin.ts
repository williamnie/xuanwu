import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import { resolveCodexRolloutPath, safeCodexRolloutPath } from "../../../providers/codex/rolloutRecoveryPaths.ts";
import type { ReviewTask } from "../delivery/reviewTypes.ts";

/** 仅供本机主人明确指定的旧评审。检查原始会话，不从作者回复、历史摘要或复制的会话推断归属。 */
export async function verifyLocalReview(home: string, task: ReviewTask, origin: NonNullable<ReviewTask["localReviewer"]>) {
  const { thread, issue } = origin, root = task.repository.root;
  if (!task.deep || task.deep.previous || task.link.nodeId !== "local" || task.deep.authorThread === thread ||
      !Number.isSafeInteger(issue) || issue < 1) return false;
  const roots = [join(home, ".codex", "sessions")];
  const path = await resolveCodexRolloutPath({
    provider: "codex", provider_session_id: thread, ephemeral: false, id: thread, sessionId: thread,
  }, roots);
  if (!path || !safeCodexRolloutPath(await realpath(path), [await realpath(roots[0])])) return false;
  const file = await open(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const initial = await file.stat();
    if (!initial.isFile() || initial.size > 128 * 1024 * 1024) return false;
    let identity = false, first = "", active = "", checked = false, pinned = false, completed = false;
    const see = (text: string) => {
      if (!first) first = text;
      if (text.includes(".." + task.oid)) pinned = true;
    };
    for await (const line of file.readLines()) {
      if (!line.trim()) continue;
      const { type, payload: p } = JSON.parse(line);
      if (type === "session_meta") {
        if (identity || p.id !== thread || p.cwd !== root || !(p.originator === "xuanwu" || p.thread_source === "subagent")) return false;
        identity = true;
      } else if (type === "event_msg" && p.type === "task_started") {
        if (!identity || active || !p.turn_id) return false;
        active = p.turn_id; checked = false; completed = false;
      } else if (type === "turn_context") {
        if (!active || active !== p.turn_id || p.cwd !== root || p.sandbox_policy?.type !== "read-only" || p.approval_policy !== "never") return false;
        checked = true;
      } else if (active && type === "response_item" && p.type === "message" && p.role === "user") {
        for (const part of p.content) if (typeof part.text === "string" && !/^(# AGENTS\.md |<environment_context>)/.test(part.text)) see(part.text);
      } else if (type === "event_msg" && p.type === "item_completed" && p.thread_id === thread && p.turn_id === active &&
          p.item?.type === "FunctionCallOutput" && p.item.namespace === "codex_app" && p.item.name === "send_message_to_thread" && p.item.kind === "delegation") {
        const delegated = /^<codex_delegation>[\s\S]*?<input>([\s\S]+)<\/input>\s*<\/codex_delegation>$/.exec(p.item.output);
        if (delegated) see(delegated[1]);
      } else if (type === "event_msg" && p.type === "task_complete") {
        if (!active || p.turn_id !== active || !checked) return false;
        active = ""; completed = true;
      } else if (type === "event_msg" && p.type === "turn_aborted") return false;
    }
    const after = await lstat(path);
    return completed && !active && pinned && initial.ino === after.ino && initial.dev === after.dev && initial.size === after.size && initial.mtimeMs === after.mtimeMs &&
      first.startsWith("请只读 review 一下「Issue #" + issue + " ") && first.includes("（" + (task.base ?? "空树") + "..");
  } finally { await file.close(); }
}
