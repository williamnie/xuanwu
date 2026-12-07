/**
 * ADR-XW-0101：导入脚本时的秘密扫描。
 *
 * 通用规则（security/redactionRegistry.ts）按「名字像 TOKEN 的东西 = 任意值」判，用在日志脱敏上偏严是对的；
 * 但脚本里大量是 `file_token = data.get("fileToken", "")`、`f"Bearer {token}"` 这类读取变量的代码，会被误判。
 * 这里只对脚本：
 * - 私钥、AWS / GitHub / sk-live 类密钥、JWT 这些值本身就是秘密的，照旧一律拦；
 * - 名字像秘密的赋值、Bearer：只有右边是像真值的字面量（引号里 ≥ 8 个字符，或 ≥ 16 位的裸串）才拦；
 *   函数调用、属性访问、环境变量、模板插值、空串都不算。
 * 文字文件仍走通用规则，不受影响。
 */
import { redactionRegistry } from "../security/redactionRegistry.ts";
import { bt } from "../i18n/text.ts";

const ALWAYS_SECRET = [
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:gh[oprsu]_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{20,})\b/,
  /\b(?:sk|rk|pk)-(?:live|prod)-[A-Za-z0-9_-]{12,}\b/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/
];
const SECRET_NAME = /[A-Za-z0-9_-]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API[_-]?KEY|ACCESS[_-]?KEY|PRIVATE[_-]?KEY)[A-Za-z0-9_-]*/i;
const ASSIGNMENT = new RegExp(`(?<![A-Za-z0-9_-])${SECRET_NAME.source}["']?\\s*(?:=|:(?!\\/\\/)|:=)\\s*(.+)$`, "i");
const BEARER = /\bBearer\s+([^\s"'`,;)]+)/i;

/** 返回疑似秘密所在行的说明；没有返回空串。 */
export function scriptSecretLine(text: string): string {
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    if (scriptLineHasSecret(lines[index]!)) return bt("b.skills.scriptSecretScan.1", { value: index + 1 });
  }
  return "";
}

export function scriptLineHasSecret(line: string): boolean {
  if (ALWAYS_SECRET.some((pattern) => pattern.test(line)) || redactionRegistry.containsRegistered(line)) return true;
  const assigned = ASSIGNMENT.exec(line)?.[1];
  if (assigned !== undefined && literalLooksSecret(assigned)) return true;
  const bearer = BEARER.exec(line)?.[1];
  return bearer !== undefined && bareLooksSecret(bearer);
}

function literalLooksSecret(raw: string): boolean {
  const value = raw.trim().replace(/[,;)]+$/, "").trim();
  const quoted = /^[rbuf]{0,2}(["'`])(.*?)\1$/i.exec(value);
  if (quoted) {
    const inner = quoted[2]!;
    if (/^[rbuf]{0,2}f/i.test(value) && inner.includes("{")) return false; // f-string 插值
    if (/\$\{|\{\{|^<.*>$|^\*+$|^x+$/i.test(inner)) return false; // 模板、占位
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(inner)) return false; // URL 常量，不是值
    if (/^[A-Za-z_.:-]+$/.test(inner)) return false; // 字段名、头名这类不含数字的单词串
    if (/^[a-z][a-z0-9]*(?:_+[a-z0-9]+)+$/.test(inner)) return false; // 纯小写 snake_case 标识符（如 colorToken: "common_level2_base_color"）
    return inner.length >= 8 && !/\s/.test(inner);
  }
  return bareLooksSecret(value);
}

/** 裸值：≥ 16 位、只含值样字符（不含下划线，排除变量名）、字母数字都有，且不是调用 / 属性访问 / 变量引用。 */
function bareLooksSecret(value: string): boolean {
  if (/[(){}[\]$]/.test(value)) return false;
  return /^[A-Za-z0-9.~+/=-]{16,}$/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value) && !/^[A-Za-z]+(?:\.[A-Za-z]+)+$/.test(value);
}
