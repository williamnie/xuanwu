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

/** 严格按 UTF-8 解码；含 NUL 或不是合法 UTF-8 的一律当非文字文件。 */
export function decodeKnowledgeText(bytes: Uint8Array): string | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? undefined : text;
  } catch { return undefined; }
}
