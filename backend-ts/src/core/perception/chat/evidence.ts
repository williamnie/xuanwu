import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";

// 拆分只给主脑提供稳定的原文位置，不在这里推断某句属于谁、是否已经办完。
/** 编号必须成组。数字紧邻的时间、版本号和链接中的分隔符都不是新要求。 */
function bullets(text: string) {
  const offsets: number[] = [];
  const marker = /(?:^|[\s。！？；;，,]|(?<=[\u4e00-\u9fff]))([1-9]\d?)(?:[、：:]|[.)）](?=\s|[\u4e00-\u9fff]))(?!\d)/gu;
  for (const m of text.matchAll(marker)) {
    if (Number(m[1]) !== offsets.length + 1) continue;
    const i = m.index! + m[0].indexOf(m[1]);
    if (/(?:https?:\/\/|www\.)\S*$/iu.test(text.slice(Math.max(0,i-120),i))) continue;
    offsets.push(i);
  }
  return offsets.length>1 ? offsets : [];
}

export function segments(text: string) {
  // 引用是上文，不计入本条的验收范围。
  const body = text.split(/\n> 引用 /)[0];
  const starts = bullets(body);
  const parts = starts.length ? starts.map((at,i)=>body.slice(i===0?0:at,starts[i+1]))
    : body.split(/(?<=[。！？；;\n])|(?<=[，,])(?=\s*(?:另外|另请|再|还有|同时|以及|并且))/u).filter(s => s.trim());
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
