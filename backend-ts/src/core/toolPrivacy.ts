import { isSensitiveFieldName, redactionRegistry } from "../security/redactionRegistry.ts";

const hidden = "[redacted]";
const extra = /^(?:env|environ|(?:request|response|extra)?headers?|passwd|passphrase|otp|pinCode|verificationCode|oneTimeCode|codeVerifier|密码|口令|密钥|令牌|验证码|认证码|授权码|动态码|登录码|私钥)$/i;
const sensitive = (key: string) => isSensitiveFieldName(key) || extra.test(key.replace(/[-_.]/g, ""));
// curl 的 -u/-b 带凭据，git push -u、git checkout -b 后面却是远端和分支名。
const http = /\b(?:curl|wget)\b/i;
const option = (flag: string, network: boolean) => flag === "-H" || network && /^(?:-[ub]|--user)$/.test(flag)
  || flag.startsWith("--") && (sensitive(flag.slice(2)) || /^--(?:auth|proxy-user|key|cookie-jar)$/i.test(flag));

// 命令内嵌的 JSON 不是整个结果，headers、env 仍要连同其中的任意字段一起隐藏。
function groupEnd(text: string, start: number) {
  let depth = 0, quote = "";
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === "\\") i++;
      else if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "{" || char === "[") depth++;
    else if ((char === "}" || char === "]") && !--depth) return i + 1;
  }
  return text.length;
}

// 扫到敏感参数才消费它的值。--silent -H 'X-Key: ...' 不能让前一个开关吞掉后一个。
function fields(text: string): string {
  const network = http.test(text);
  const names = /(?<![\w.-])(?:(--[\w.-]+)(?:[ \t]*=[ \t]*|[ \t]+)|(-[Hub])(?:=|[ \t]*)|(["']?)([a-zA-Z_][\w.-]*)\3[ \t]*[:=][ \t]*)/g;
  const value = /"(?:[^"\\\n]|\\.)*(?:"|$)|'[^'\n]*(?:'|$)|(?:[^\s"\\';|&,}]|\\.)+/my;
  let at = 0, result = "";
  for (let match; (match = names.exec(text));) {
    const [, long, short, , key] = match;
    if (key ? !sensitive(key) : !option(long || short, network)) continue;
    const start = names.lastIndex;
    if (text[start] === "{" || text[start] === "[") {
      result += text.slice(at, start) + hidden;
      at = names.lastIndex = groupEnd(text, start);
      continue;
    }
    value.lastIndex = start;
    if (!value.test(text)) continue;
    const quote = /^["']$/.test(text[start]) ? text[start] : "";
    result += text.slice(at, start) + quote + hidden + quote;
    at = names.lastIndex = value.lastIndex;
  }
  return result + text.slice(at);
}

function plain(text: string): string {
  const cleaned = text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, hidden)
    .replace(/data:(?:image|audio|video)\/[\w.+-]+;base64,[a-z0-9+/=_-]+/gi, hidden)
    .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|(?:xn|xw)_[A-Za-z0-9_-]{24,})/g, hidden)
    .replace(/(\b[a-z][\w+.-]{0,18}:\/\/)[^/\s?#@"']+@/gi, "$1[redacted]@")
    .replace(/([?&])([\w.-]+)=([^&#\s"']*)/g, (all, prefix, key) =>
      sensitive(key) || /^(?:key|auth|code|sig|signature|x-amz-signature)$/i.test(key) ? prefix + key + "=" + hidden : all)
    .replace(/\b(?:set-)?cookie[ \t]*[:=][^\r\n]*/gi, "[已隐藏 Cookie]")
    .replace(/((?:密码|口令|验证码|认证码|授权码|登录码|动态码|密钥|令牌)(?:[ \t]*[:：=是为][ \t]*|[ \t]+))[^\s，。；,;]+/g, "$1[redacted]");
  return redactionRegistry.redactText(fields(cleaned));
}

function textOf(text: string, depth: number): string {
  if (depth > 48) return hidden;
  // 包含结构化结果的工具和命令会在末尾附加退出状态。正常 JSON 保留原排版。
  if (/^\s*[[{"]/.test(text)) {
    const end = text.indexOf("\n\n【"), body = end < 0 ? text : text.slice(0, end);
    try {
      const parsed = JSON.parse(body);
      const safe = JSON.stringify(valueOf(parsed, depth + 1));
      // 同名字段解析时只留最后一个，不能因最后一个已打码就放回原文。
      return (safe === JSON.stringify(parsed) && plain(body) === body ? body : safe) + (end < 0 ? "" : plain(text.slice(end)));
    } catch { /* 不是完整 JSON，按普通文本遮盖。 */ }
  }
  return plain(text);
}

function valueOf(value: unknown, depth: number): unknown {
  if (depth > 48) return hidden;
  if (typeof value === "string") return textOf(value, depth);
  if (Array.isArray(value)) {
    const network = value.some(item => typeof item === "string" && http.test(item));
    return value.map((item, i) => i && typeof value[i - 1] === "string" && option(value[i - 1], network)
      ? hidden : valueOf(item, depth + 1));
  }
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const format = record.mimeType ?? record.mime_type ?? record.mediaType ?? record.media_type ?? record.type;
  const media = typeof format === "string" && /^(?:image|audio|video|base64)(?:\/|$)/i.test(format);
  return Object.fromEntries(Object.entries(record).map(([key, item]) => [
    key, sensitive(key) || /(?:^|[_-]|image|audio|video)base64$/i.test(key) || media && /^(?:data|bytes|content)$/i.test(key)
      ? hidden : valueOf(item, depth + 1),
  ]));
}

/** 仅用于记录副本。MCP 安装参数可能把密钥放在任意位置，按备份的约定整体省略。 */
export function toolArgs(name: string, value: unknown): unknown {
  return name === "mcp_add" ? hidden : valueOf(value, 0);
}

export function toolText(name: string, text: string): string {
  return name === "mcp_add" ? hidden : textOf(text, 0);
}
