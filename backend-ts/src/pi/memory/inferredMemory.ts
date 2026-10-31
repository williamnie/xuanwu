import { createHash } from "node:crypto";
import type { RunnerDatabase } from "../../db/database.ts";
import { rememberPiMemoryItem, type PiMemoryItem } from "../../db/repositories/pi.ts";
import { PiMemoryWriteError } from "../../db/repositories/pi/memoryHistory.ts";
import { cleanString } from "../../util/values.ts";
import { INBOX_TRIAGE_SOURCE, isInboxInferredKind, reusableMemoryRejection, type InboxInferredKind } from "./memoryPolicy.ts";

/** TD-1 7.2 第 5 条：单段最多写 5 条推断记忆。 */
export const INFERRED_MEMORY_SEGMENT_LIMIT = 5;
/** TD-4 3.2 第 2 条：每个来源每天（按实际写入时间的 UTC 自然日）最多 50 条，超出丢弃并计数。 */
export const INFERRED_MEMORY_DAILY_LIMIT = 50;
/** TD-4 第 6 节：commitment 未给 valid_until 时默认 30 天到期。 */
export const COMMITMENT_DEFAULT_TTL_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_CITATION_ID_CHARS = 512;

/** 分拣输出里的一条记忆（TD-1 7.1 `memories[]`）。 */
export type InferredMemoryCandidate = {
  text: string;
  kind: string;
  about?: string;
  valid_until?: string;
  confidence?: string | number;
};

/** 引擎提供的段上下文；scope 由这里决定，模型只能给 `about`。 */
export type InferredMemorySegment = {
  /** 插件实例 id（inbox_chats.source）。 */
  source: string;
  /** inbox_chats.id。 */
  inboxChatID: number | string;
  /** 段内出现的发送方 person_key（不含本人）。 */
  senders: string[];
  /** TD-1 7.4 决定的会话项目；空表示没有项目。 */
  projectID?: string;
  /** 给人看的来源标签，例如 `dingtalk · 张三（单聊） · 10-30`。 */
  sourceLabel?: string;
  /** 这条结论覆盖的段内消息 ref。 */
  eventRefs?: string[];
  /** 到期计算的基准时间；回放时可传段内消息时间。当日额度始终按实际写入时间计。 */
  now?: Date;
};

export type InferredMemoryRejection = { index: number; reason: string };

export type InferredMemoryResult = {
  written: PiMemoryItem[];
  rejected: InferredMemoryRejection[];
  dropped: { segment_limit: number; daily_limit: number };
};

/**
 * TD-4 的唯一 source_inferred 写入口：不经审批，但受上限、scope 规则、引擎生成 key、
 * 抑制表与“不能覆盖其他权威”约束。被拒或被丢弃的条目只计数，不抛错，分拣主流程继续。
 */
export function rememberInferredMemory(
  db: RunnerDatabase, segment: InferredMemorySegment, candidates: InferredMemoryCandidate[]
): InferredMemoryResult {
  const result: InferredMemoryResult = { written: [], rejected: [], dropped: { segment_limit: 0, daily_limit: 0 } };
  const source = cleanString(segment.source);
  const chatID = cleanString(String(segment.inboxChatID ?? ""));
  const now = segment.now ?? new Date();
  if (!source || !chatID) {
    candidates.forEach((_, index) => result.rejected.push({ index, reason: "inferred memory requires source and inbox chat" }));
    return result;
  }
  result.dropped.segment_limit = Math.max(0, candidates.length - INFERRED_MEMORY_SEGMENT_LIMIT);
  let todayCount = inferredWritesToday(db, source, new Date());
  candidates.slice(0, INFERRED_MEMORY_SEGMENT_LIMIT).forEach((candidate, index) => {
    const kind = cleanString(candidate.kind);
    const content = cleanString(candidate.text);
    if (!isInboxInferredKind(kind)) {
      result.rejected.push({ index, reason: "inbox_triage memory kind must be person_fact, project_fact, commitment or episode" });
      return;
    }
    const expiresAt = inferredExpiry(kind, candidate.valid_until, now);
    if (expiresAt === null) { result.rejected.push({ index, reason: "valid_until is already past" }); return; }
    const { scope, scopeID } = inferredScope(kind, candidate.about, segment, source, chatID);
    const memoryKey = inferredMemoryKey(kind, scopeID, content);
    const confidence = inferredConfidence(candidate.confidence);
    const rejection = reusableMemoryRejection({
      authority: "source_inferred", confidence, content, kind, memoryKey, scope, source: INBOX_TRIAGE_SOURCE
    });
    if (rejection) { result.rejected.push({ index, reason: rejection }); return; }
    if (todayCount >= INFERRED_MEMORY_DAILY_LIMIT) { result.dropped.daily_limit++; return; }
    try {
      const before = historyWatermark(db);
      const item = rememberPiMemoryItem(db, {
        id: crypto.randomUUID(),
        scope, scope_id: scopeID, kind, content, memory_key: memoryKey,
        layer: "long_term",
        source_type: INBOX_TRIAGE_SOURCE,
        source_id: source,
        citation_type: "inbox_chat",
        citation_id: `${chatID}#${(segment.eventRefs ?? []).map(cleanString).filter(Boolean).join(",")}`.slice(0, MAX_CITATION_ID_CHARS),
        citation_label: cleanString(segment.sourceLabel),
        confidence,
        authority: "source_inferred",
        authorized_by: "", authorized_at: "",
        expires_at: expiresAt
      });
      // 完全相同的重放不写历史，也不占当日额度。
      if (historyWatermark(db) > before) todayCount++;
      result.written.push(item);
    } catch (error) {
      if (!(error instanceof PiMemoryWriteError)) throw error;
      result.rejected.push({ index, reason: error.message });
    }
  });
  return result;
}

/** TD-4 第 5 节的 scope 规则；模型给出的 `about` 只在命中段内发送方时生效。 */
export function inferredScope(
  kind: InboxInferredKind, about: string | undefined, segment: InferredMemorySegment, source: string, chatID: string
): { scope: string; scopeID: string } {
  if (kind === "person_fact") {
    const person = cleanString(about);
    if (person && segment.senders.map(cleanString).includes(person)) return { scope: "person", scopeID: `${source}:${person}` };
  }
  if (kind === "project_fact" && cleanString(segment.projectID)) return { scope: "project", scopeID: cleanString(segment.projectID) };
  return { scope: "inbox_chat", scopeID: chatID };
}

/** `inbox.<kind>.<scope_id 短哈希>.<归一化正文短哈希>`；只做完全相同内容的去重。 */
export function inferredMemoryKey(kind: InboxInferredKind, scopeID: string, content: string): string {
  return `inbox.${kind}.${shortHash(scopeID, 12)}.${shortHash(normalizeInferredContent(content), 16)}`;
}

export function normalizeInferredContent(content: string): string {
  return content.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** 返回 ISO 到期时间；'' 表示不过期；null 表示给定的 valid_until 已过期。 */
export function inferredExpiry(kind: InboxInferredKind, validUntil: string | undefined, now: Date): string | null {
  const text = cleanString(validUntil);
  const parsed = text ? Date.parse(text) : Number.NaN;
  if (Number.isFinite(parsed)) return parsed <= now.getTime() ? null : new Date(parsed).toISOString();
  return kind === "commitment" ? new Date(now.getTime() + COMMITMENT_DEFAULT_TTL_DAYS * DAY_MS).toISOString() : "";
}

function inferredConfidence(value: string | number | undefined): string {
  if (typeof value === "number" && Number.isFinite(value)) return value < 0.5 ? "low" : value < 0.8 ? "medium" : "high";
  const text = cleanString(value);
  return ["low", "medium", "high"].includes(text) ? text : "medium";
}

function inferredWritesToday(db: RunnerDatabase, source: string, now: Date): number {
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  // 历史表在遗忘后仍保留 source_type/source_id，额度不会因遗忘被刷新。
  return db.sqlite.query<{ count: number }, [string, string, string]>(`select count(*) as count from pi_memory_history
    where operation in ('create', 'remember') and recorded_at >= ?
      and json_extract(snapshot_json, '$.source_type')=? and json_extract(snapshot_json, '$.source_id')=?`)
    .get(dayStart, INBOX_TRIAGE_SOURCE, source)!.count;
}

function historyWatermark(db: RunnerDatabase): number {
  return db.sqlite.query<{ id: number }, []>("select coalesce(max(rowid), 0) as id from pi_memory_history").get()!.id;
}

function shortHash(value: string, length: number): string {
  return createHash("sha256").update(value).digest("hex").slice(0, length);
}
