import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";

// 拆分只给主脑提供稳定的原文位置，不在这里推断某句属于谁、是否已经办完。
export function segments(text: string) {
  const parts = text.split(/(?<=[。！？；;\n])|(?<=[，,])(?=\s*(?:另外|另请|再|还有|同时|以及|并且))/u).filter(s => s.trim());
  return parts.length > 1 ? parts.map((text, i) => ({ id: String(i + 1), text })) : undefined;
}

export function revisionOf(line: SourceEventLine) {
  const rev = String(line.hints.revision ?? "");
  return /^\d{1,17}$/.test(rev) ? rev : line.hints.unavailable ? "deleted" : "1";
}

export function recipientOf(line: SourceEventLine, known: string[], quote?: string) {
  const { hints, reply_target: target, chat } = line;
  if (!line.is_self || hints.at_all) return null;
  const keys: unknown[] = [];
  if (chat.type === "direct") {
    keys.push(...known);
    if (target?.chat === "direct" && target.conversationId === chat.key) keys.push(target.openDingtalkId);
    if (target?.chat_id === chat.key && hints.recipient_key) keys.push(hints.recipient_key);
  } else {
    if (Array.isArray(hints.mention_keys)) keys.push(...hints.mention_keys);
    if (quote) keys.push(quote);
  }
  const [key] = keys;
  return new Set(keys).size === 1 && typeof key === "string" && key.trim() && !key.startsWith("name:") && key !== line.sender.key ? key : null;
}
