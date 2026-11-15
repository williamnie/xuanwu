import { createHash } from "node:crypto";
import { containsSensitiveMemoryContent } from "./memoryPolicy.ts";

// 朱雀 looksSecret 的规则：宁可多拦，拦下的用户改掉源文件再扫。
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /(?:password|passwd|pwd|api[_-]?key|secret|token|密码|口令)\s*(?:[:：=]|是)\s*["'`]?[^\s"'`，。]{6,}/i
];

/** 看着像密钥、密码：朱雀 looksSecret 的规则 + 玄武记忆写入的敏感内容规则（入库时同样会拒绝）。 */
export function memoryImportSecretReason(text: string): string {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) return "looks like a secret (key, token or password)";
  if (containsSensitiveMemoryContent(text)) return "memory content contains sensitive data";
  return "";
}

/** 正文归一化（折叠空白）后的 sha256；同一内容在不同文件里哈希相同。 */
export function memoryImportContentHash(content: string): string {
  return createHash("sha256").update(content.replace(/\s+/g, " ").trim()).digest("hex");
}

