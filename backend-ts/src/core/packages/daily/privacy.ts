import { redactSensitiveText } from "../../../util/redact.ts";
import { holdsKey } from "../files.ts";

/** 先盖再截，避免把一把密钥截成认不出的半把。 */
export function clean(text: string): string {
  if (holdsKey(text)) return "[已隐藏私钥]";
  return redactSensitiveText(text
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, "[redacted]")
    .replace(/(["'][\w.-]*(?:token|secret|password|api[_-]?key)["']\s*:\s*)(["']).*?\2/gi, "$1[redacted]")
    .replace(/(密钥|密码|令牌)\s*[:：=是]\s*[^\s，。；]+/g, "$1已隐藏"))
    .replace(/\s+/g, " ").trim();
}
