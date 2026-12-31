import { withoutMemoryCitation } from "../../../app/sessionPresentation.ts";
import { brief, clean, maskPrivate } from "../daily/privacy.ts";

// 先去引用和敏感内容，再截取首尾。分类不需要文件位置和链接中的身份信息。
function hideLocations(text: string) {
  return text.replace(/\b(?:[a-z][a-z0-9+.-]*:\/\/|data:[^,\s]*,)[^\s，。；！？)\]>"'`]+/gi, "[链接]")
    .replace(/(?:~\/|[a-z]:\\|\/(?:Users|home|private|var|tmp)\/|(?<![\p{L}\p{N}_])\/)[^\s，。；！？)\]>"'`]+/giu, "[路径]");
}

export function excerpt(text: string, limit: number) {
  return brief(hideLocations(clean(text)), limit);
}

/** 先处理整段，避免裁掉 Cookie、私钥或签名链接的开头后，帮手收到无法识别的后半段。 */
export function replyTail(text: string, limit = 4000) {
  const safe = maskPrivate(withoutMemoryCitation(text));
  return safe.length <= limit ? safe : hideLocations(safe).slice(-limit);
}

/** 只认完整的自动化回执。正文引用标记、示例和其他决定仍交给帮手。 */
export function silentHeartbeat(reply: string): boolean {
  return /^<heartbeat>\s*<automation_id>\s*[^<>\s]+\s*<\/automation_id>\s*<decision>\s*DONT_NOTIFY\s*<\/decision>\s*<message>[^<]*<\/message>\s*<\/heartbeat>$/.test(reply.trim());
}
