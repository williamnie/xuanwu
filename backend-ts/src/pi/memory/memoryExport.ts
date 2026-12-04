// TD-9 第 3.1、3.4 节：记忆页的筛选与 Markdown 导出。存储真值仍是 pi_memory_items，这里只读。
import type { PiMemoryItem } from "../../db/repositories/pi.ts";
import { cleanString } from "../../util/values.ts";
import { memoryCategory, type MemoryCategory } from "./memoryPolicy.ts";
import { bt } from "../../i18n/text.ts";

export const MEMORY_PAGE_STATUSES = ["active", "disabled", "expired", "pending_review"] as const;
export const MEMORY_PAGE_CATEGORIES = ["fact", "episode", "procedure", "project_note", "imported"] as const;

export type MemoryPageFilter = {
  category?: string;
  status?: string;
  q?: string;
  hideImported?: boolean;
  now?: Date;
};

export function memoryExpired(item: Pick<PiMemoryItem, "expires_at">, now: Date = new Date()): boolean {
  const expiresAt = cleanString(item.expires_at);
  if (!expiresAt) return false;
  const time = Date.parse(expiresAt);
  return Number.isFinite(time) && time <= now.getTime();
}

/**
 * 仓库层筛完 authority / scope / disabled 之后，在这里补 category、状态里的"已过期"、关键词。
 * active = 未停用且未过期；expired = 未停用但已过期；disabled = 已停用。
 */
export function filterMemoryPageItems(items: PiMemoryItem[], filter: MemoryPageFilter): PiMemoryItem[] {
  const now = filter.now ?? new Date();
  const category = cleanString(filter.category);
  const status = cleanString(filter.status).toLowerCase();
  const terms = cleanString(filter.q).toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    const own = memoryCategory(item.kind);
    // 项目须知和导入的原文不需要用户逐条确认。
    if (status === "pending_review" && (own === "project_note" || own === "imported")) return false;
    if (filter.hideImported && !category && own === "imported") return false;
    if (category && own !== category) return false;
    if (status === "active" || status === "pending_review") {
      if (memoryExpired(item, now)) return false;
    } else if (status === "expired") {
      if (!memoryExpired(item, now)) return false;
    }
    if (terms.length) {
      const haystack = [item.content, item.kind, item.memory_key, item.citation_label, item.scope_id].join("\n").toLowerCase();
      if (!terms.every((term) => haystack.includes(term))) return false;
    }
    return true;
  });
}

const CATEGORY_TITLES = (): Record<Exclude<MemoryCategory, "">, string> => ({ fact: bt("b.pi.memory.memoryExport.1"), episode: bt("b.pi.memory.memoryExport.2"), procedure: bt("b.pi.memory.memoryExport.3"), project_note: bt("b.pi.memory.memoryExport.17"), imported: bt("b.pi.memory.memoryExport.18") });
const AUTHORITY_LABELS = (): Record<string, string> => ({
  user_explicit: bt("b.pi.memory.memoryExport.4"), evidence_backed: bt("b.pi.memory.memoryExport.5"), source_inferred: bt("b.pi.memory.memoryExport.6"), advisory: bt("b.pi.memory.memoryExport.7")
});

/**
 * 按层分节，每条一行：正文 + 括号里的权威与来源；受管记忆单独一节"放权规则"。
 * 已遗忘的记忆已从表中删除，自然不会导出；停用的只有 includeDisabled 时导出并标注。
 */
export function exportMemoryMarkdown(items: PiMemoryItem[], options: { includeDisabled?: boolean; now?: Date } = {}): string {
  const now = options.now ?? new Date();
  const visible = items.filter((item) => options.includeDisabled || !item.disabled);
  const managed = visible.filter((item) => item.managed_by !== "");
  const regular = visible.filter((item) => item.managed_by === "");
  const sections: Array<{ title: string; items: PiMemoryItem[] }> = [
    ...(Object.keys(CATEGORY_TITLES()) as Array<Exclude<MemoryCategory, "">>).map((category) => ({
      title: CATEGORY_TITLES()[category], items: regular.filter((item) => memoryCategory(item.kind) === category)
    })),
    { title: bt("b.pi.memory.memoryExport.8"), items: regular.filter((item) => memoryCategory(item.kind) === "") },
    { title: bt("b.pi.memory.memoryExport.9"), items: managed }
  ];
  const lines = [bt("b.pi.memory.memoryExport.10"), "", bt("b.pi.memory.memoryExport.11", { value: now.toISOString() })];
  for (const section of sections) {
    if (section.items.length === 0) continue;
    lines.push("", `## ${section.title}`, "");
    for (const item of sortForExport(section.items)) lines.push(`- ${exportLine(item, now)}`);
  }
  return `${lines.join("\n")}\n`;
}

function sortForExport(items: PiMemoryItem[]): PiMemoryItem[] {
  return [...items].sort((left, right) => right.pinned - left.pinned || left.kind.localeCompare(right.kind) ||
    left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id));
}

function exportLine(item: PiMemoryItem, now: Date): string {
  const text = item.content.replace(/\s*\r?\n\s*/g, " ").trim();
  const notes = [AUTHORITY_LABELS()[item.authority] ?? item.authority, memorySourceLabel(item)].filter(Boolean);
  if (item.disabled) notes.push(bt("b.pi.memory.memoryExport.12"));
  else if (memoryExpired(item, now)) notes.push(bt("b.pi.memory.memoryExport.13"));
  return bt("b.pi.memory.memoryExport.14", { text, value: notes.join(" · ") });
}

/** 给人看的来源：推断记忆的来源标签、经验的 issue / run、导入的原文件、受管记忆的规则。 */
export function memorySourceLabel(item: PiMemoryItem): string {
  if (item.managed_by) return bt("b.pi.memory.memoryExport.15", { source_id: item.source_id });
  if (item.source_type.startsWith("import:")) return item.citation_id ? bt("b.pi.memory.memoryExport.16", { citation_id: item.citation_id }) : item.source_type;
  if (item.citation_label) return item.citation_label;
  if (item.citation_type && item.citation_id) return `${item.citation_type}:${item.citation_id}`;
  return item.source_type;
}
