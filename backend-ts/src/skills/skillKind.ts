// TD-8 B3：技能分两类。不加存储字段，由是否有有效的 runtime manifest 推导：
// 有的是可执行技能（ADR-0058 的 handler 与 capability 门禁），没有的是知识型技能（只是说明书，只能读）。
import { extname } from "node:path";

export type SkillKind = "executable" | "knowledge";

/** 知识型技能可读、可导入的文字文件扩展名。 */
export const KNOWLEDGE_TEXT_EXTENSIONS: ReadonlySet<string> = new Set([".md", ".txt", ".yaml", ".yml", ".json"]);

export function skillKindOf(metadata: { runtime_manifest_path?: string }): SkillKind {
  return metadata.runtime_manifest_path ? "executable" : "knowledge";
}

/** 相对路径的每一段都不是隐藏文件，且扩展名在文字文件白名单里。 */
export function isKnowledgeTextPath(path: string): boolean {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.some(part => part.startsWith(".") || part === "..")) return false;
  return KNOWLEDGE_TEXT_EXTENSIONS.has(extname(parts.at(-1)!).toLowerCase());
}

/** 技能自带的脚本（按扩展名）。ADR-XW-0101 起导入时一并保留，由玄武经 host_shell 运行，非只读命令仍要批准。 */
export const SKILL_SCRIPT_EXTENSIONS: ReadonlySet<string> = new Set([".sh", ".bash", ".zsh", ".fish", ".py", ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".tsx", ".jsx", ".rb", ".pl", ".php", ".ps1", ".bat", ".cmd", ".lua", ".go", ".rs", ".java", ".swift", ".applescript"]);
/** 没有扩展名但应随技能保留的说明文件。 */
const PLAIN_TEXT_NAMES: ReadonlySet<string> = new Set(["license", "notice", "copying", "readme"]);

export function isSkillScriptPath(path: string): boolean {
  return SKILL_SCRIPT_EXTENSIONS.has(extname(path).toLowerCase());
}

/** 导入 / inline 技能允许的文件：文字文件、脚本、LICENSE / NOTICE 等无扩展名说明。隐藏文件和越界路径一律不收。 */
export function isImportableSkillPath(path: string): boolean {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.some(part => part.startsWith(".") || part === "..")) return false;
  const name = parts.at(-1)!;
  return isKnowledgeTextPath(path) || isSkillScriptPath(name) || (extname(name) === "" && PLAIN_TEXT_NAMES.has(name.toLowerCase()));
}

/** 严格按 UTF-8 解码；含 NUL 或不是合法 UTF-8 的一律当非文字文件。 */
export function decodeKnowledgeText(bytes: Uint8Array): string | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? undefined : text;
  } catch { return undefined; }
}
