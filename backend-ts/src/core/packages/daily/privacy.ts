import { redactSensitiveText } from "../../../util/redact.ts";
import { holdsKey } from "../files.ts";

/** 先盖再截，避免把一把密钥截成认不出的半把。Cookie 一行里可以有好几对。 */
export function maskPrivate(text: string): string {
  if (holdsKey(text)) return "[已隐藏私钥]";
  return redactSensitiveText(text
    .replace(/<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/gi, "")
    .replace(/(?:<\/?(?:oai-mem-|citation_entries|rollout_ids)|…(?:tion_entries|rollout_ids)>)[\s\S]*$/i, "")
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, "[redacted]")
    .replace(/\b(?:set-)?cookie[ \t]*[:=][^\r\n]*/gi, "[已隐藏 Cookie]")
    .replace(/(["'][\w.-]*(?:token|secret|password|cookie|(?:api|access)[_-]?key)["']\s*:\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^,\s}]+)/gi, "$1[redacted]")
    .replace(/(密钥|密码|令牌)\s*[:：=是]\s*[^\s，。；]+/g, "$1已隐藏"));
}

export function clean(text: string): string {
  return maskPrivate(text).replace(/\s+/g, " ").trim();
}

export const caution = /未|没|失败|中断|待确认|做不了|不能|还差|blocked|failed|not |pending/i;

/** 送帮手和显示时都要缩短。先给失败、限制各留一段上下文，再把剩下的位置分给首尾。 */
export function brief(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const spans: Array<[number, number]> = [], count = Math.floor(limit / 50);
  for (const hit of text.matchAll(new RegExp(caution, "gi"))) {
    const start = Math.max(0, hit.index - 16), end = Math.min(text.length, hit.index + 24);
    const last = spans.at(-1);
    if (last && end <= last[1] + 8) continue;
    if (spans.length === count) spans.pop(); // 超过预算仍保留最后的结论
    spans.push([start, end]);
  }
  const edge = Math.floor((limit - spans.length * 41 - 1) / 2);
  let result = text.slice(0, edge), at = edge;
  for (const [start, end] of [...spans, [text.length - edge, text.length]]) {
    if (start > at) result += "…";
    result += text.slice(Math.max(at, start), end);
    at = Math.max(at, end);
  }
  return result;
}
