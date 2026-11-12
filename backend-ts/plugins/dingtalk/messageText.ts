type Json = Record<string, unknown>;
const str = (value: unknown): string => typeof value === "string" ? value.trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
const obj = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};

function nestedLine(message: Json): string {
  return `${str(message.sender) || str(message.sender_open_dingtalk_id) || "unknown"}：${str(message.content)}`;
}

export function messageText(content: string, event: Json): { text: string; quoted: boolean; forwarded: number; quotedId: string } {
  let text = content;
  const quoted = obj(event.quoted_message ?? event.quotedMessage);
  const hasQuote = Object.keys(quoted).length > 0;
  if (hasQuote) text += `\n> 引用 ${nestedLine(quoted)}`;
  const forwards = Array.isArray(event.forward_messages) ? event.forward_messages : [];
  if (forwards.length > 0) {
    text += `\n[合并转发 ${forwards.length} 条]\n${forwards.map((item) => `- ${nestedLine(obj(item))}`).join("\n")}`;
  }
  const quotedId = [quoted.messageId, quoted.message_id, quoted.msg_id, quoted.id].find(value => typeof value === "string" && value.trim() !== "");
  return { text, quoted: hasQuote, forwarded: forwards.length, quotedId: typeof quotedId === "string" ? quotedId : "" };
}

