/**
 * 在联系我渠道里回复早报的"新记住的"（docs/design/personal-agent-experience.md 5.2）：
 * - 「都对」：最近一份简报里列出的、现在仍待确认的记忆全部确认；
 * - 「记 2 不对」「第 2 条不对」：否决那一条（序号就是简报里"记 N"的 N）。
 * 整条消息必须完全匹配才算指令，否则当普通对话交给 Pi；只在联系我会话、只对用户本人生效（由调用方保证）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { confirmInferredMemory, getPiMemoryItem, rejectInferredMemory } from "../../db/repositories/pi.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { listBriefs } from "../briefs/briefs.ts";
import type { BriefMemory } from "../briefs/briefMemories.ts";
import type { ContactCommandOutcome } from "./contactCommand.ts";

export type MemoryReplyCommand = { kind: "all_right" } | { kind: "wrong"; index: number };

const ALL_RIGHT = /^\s*(都对|全对|都对的|没问题|对的)\s*[。.!！]?\s*$/;
const WRONG = /^\s*(?:记\s*|第\s*)(\d+)\s*(?:条)?\s*(?:不对|错了|不是)\s*[。.!！]?\s*$/;

export function parseMemoryReplyCommand(text: string): MemoryReplyCommand | null {
  if (ALL_RIGHT.test(text)) return { kind: "all_right" };
  const match = WRONG.exec(text);
  const index = match ? Number(match[1]) : 0;
  return index > 0 && Number.isSafeInteger(index) ? { kind: "wrong", index } : null;
}

/** 最近一份带"新记住的"的简报里仍待确认的那几条（保持简报里的序号）。 */
function pendingFromLatestBrief(db: RunnerDatabase): Array<BriefMemory & { index: number }> {
  const brief = listBriefs(db, 5).find((item) => item.facts?.memory?.recent?.length);
  return (brief?.facts.memory.recent ?? []).map((item, offset) => ({ ...item, index: offset + 1 })).filter((item) => {
    const memory = getPiMemoryItem(db, item.id);
    return Boolean(memory && !memory.disabled && memory.authority === "source_inferred" && !memory.authorized_by);
  });
}

export function handleMemoryReplyCommand(db: RunnerDatabase, text: string, actor: string): ContactCommandOutcome | null {
  const command = parseMemoryReplyCommand(text);
  if (!command) return null;
  const pending = pendingFromLatestBrief(db);
  let reply: string;
  if (command.kind === "all_right") {
    for (const item of pending) confirmInferredMemory(db, item.id, { confirmedBy: actor });
    reply = pending.length ? `记下了，${pending.length} 条都按这个来。` : "简报里新记住的都已经处理过了。";
  } else {
    const item = pending.find((entry) => entry.index === command.index);
    if (item) rejectInferredMemory(db, item.id);
    reply = item ? `好，记 ${command.index} 不算：${item.content}` : `记 ${command.index} 已经处理过了，或者不在最近的简报里。`;
  }
  createPiActionEvent(db, {
    action_id: `contact_memory:${command.kind === "wrong" ? command.index : "all"}`, actor, event_type: "contact.memory_reply",
    reason: command.kind, payload_json: JSON.stringify({ pending: pending.map((item) => item.id) })
  });
  return { handled: true, reply };
}
