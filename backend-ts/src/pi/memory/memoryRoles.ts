/**
 * ADR-XW-0103 第 8 节：记忆按用途分开。
 * - 规矩：用户亲口定的，或点头同意的规则卡；
 * - 事实：从消息、会话里推断出来的。用户点过「确认」只说明内容没错，不因此优先；
 * - 导入：别的编程智能体的工作笔记，只在问到时才查；提炼成项目须知后才给任务用（projectNotes.ts）。
 */
import type { PiMemoryItem } from "../../db/repositories/pi.ts";
import { memoryAuthorityRank } from "../../db/repositories/pi/memoryItemsModel.ts";
import { AGENT_IMPORT_SOURCE, INBOX_TRIAGE_SOURCE, PROJECT_NOTE_SOURCE } from "./memoryPolicy.ts";

type Item = Pick<PiMemoryItem, "authority" | "source_type" | "kind" | "scope" | "content" | "created_at" | "last_seen_at">;

const INFERRED_SOURCES: readonly string[] = [INBOX_TRIAGE_SOURCE, AGENT_IMPORT_SOURCE, PROJECT_NOTE_SOURCE, "memory_consolidate"];
export const PROGRESS_TTL_DAYS = 14;
// 带日期或进度说法的事实只说明当时的情况。
const PROGRESS = /\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|今天|明天|昨天|本周|下周|截至|目前|当前|本次|这次|正在|计划|尚未|暂未|已完成|已经完成/;

export function memoryRank(item: Pick<PiMemoryItem, "authority" | "source_type">): number {
  // 原始笔记排在最后：同一件事有提炼过的就先看提炼过的。
  if (item.source_type === AGENT_IMPORT_SOURCE) return memoryAuthorityRank("advisory");
  return memoryAuthorityRank(item.authority === "user_explicit" && INFERRED_SOURCES.includes(item.source_type)
    ? "source_inferred" : item.authority);
}

/** 只用来打破平手：相关度相同时，确认过的在前。 */
export function memoryVerifiedRank(item: Pick<PiMemoryItem, "authority">): number {
  return item.authority === "user_explicit" ? 0 : 1;
}

export function staleProgress(item: Item, now: Date): boolean {
  if (!INFERRED_SOURCES.includes(item.source_type) || (item.kind !== "episode" && !PROGRESS.test(item.content))) return false;
  const seen = Date.parse(item.last_seen_at || item.created_at);
  return Number.isFinite(seen) && now.getTime() - seen > PROGRESS_TTL_DAYS * 86_400_000;
}

/** 分拣能不能看这条记忆；hits 是它和本段文字对上的词数。规矩另有专门的块，这里不重复给。 */
export function usableInTriage(item: Item, hits: number, now: Date): boolean {
  if (item.source_type === AGENT_IMPORT_SOURCE || item.source_type === PROJECT_NOTE_SOURCE || item.source_type.startsWith("import:")) return false;
  if (item.authority === "user_explicit" && item.kind === "workflow") return false;
  if (staleProgress(item, now)) return false;
  return item.scope !== "global" || hits > 0 || memoryRank(item) === 0;
}

/** 分拣里，和本段没有对上词的全局偏好照给，但排在相关事实后面，只占剩下的名额。 */
export function triageTail(row: { item: Pick<PiMemoryItem, "scope">; score: number }): number {
  return Number(row.item.scope === "global" && row.score === 0);
}
