/** 消息正文里的媒体占位 → 附件元数据（personal-agent-experience 10.4）。下载时 media.ts 按消息 id 让 dws 取。 */
export type Attachment = { kind: "image" | "video" | "audio" | "file" | "other"; name: string; ref: string };

const MEDIA_KINDS: Array<[RegExp, Attachment["kind"]]> = [
  [/^图片/, "image"], [/^(视频|短视频)/, "video"], [/^语音/, "audio"], [/^文件/, "file"], [/^表情/, "other"]
];
const MEDIA_PLACEHOLDER = /\[([^\[\]\n]{1,16})\](?:\(([^)\s]*)\))?(?:[ \t]*([^\s\[\]]{1,120}\.[A-Za-z0-9]{1,8}))?/g;

export function extractAttachments(content: string, messageId: string, conversationId: string): Attachment[] {
  const attachments: Attachment[] = [];
  // 引用里的图片属于被引用的那条消息，按这条消息的 id 取不到，不算。
  const own = content.split(/\s*>\s*引用/)[0] ?? "";
  for (const match of own.matchAll(MEDIA_PLACEHOLDER)) {
    const label = match[1] ?? "";
    const kind = MEDIA_KINDS.find(([pattern]) => pattern.test(label))?.[1];
    if (!kind || kind === "other") continue;
    const params = new URLSearchParams((match[2] ?? "").replace(/,/g, "&"));
    const mediaId = params.get("mediaId") ?? "";
    const file = kind === "file" ? own.slice(match.index! + match[0].indexOf("]") + 1).match(/^[ \t]+([^\n\[\]]+?)[ \t]+fileId:[ \t]*(\S+)/) : null;
    const name = params.get("fileName") ?? params.get("name") ?? file?.[1]?.trim() ?? match[3] ?? "";
    const ref = JSON.stringify({ message_id: messageId, conversation_id: conversationId, ...(mediaId ? { media_id: mediaId } : {}), ...(file?.[2] ? { file_id: file[2] } : {}), index: attachments.length });
    attachments.push({ kind, name: name.slice(0, 200), ref });
    if (attachments.length >= 10) break;
  }
  return attachments;
}

