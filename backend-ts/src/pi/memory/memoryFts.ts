/**
 * v0.4.0 M2.3：SQLite FTS5 + BM25 记忆全文索引与增量同步。
 *
 * - 通过 tokens_text 展开中英文词 + 中文 2-gram，让 unicode61 tokenizer 在中文上也能精确命中并计算 BM25。
 * - 首次检索惰性回填缺失活跃行，增删改时由 memoryItems 实时同步；读连接（readonly）跳过写操作只读已有索引。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { AGENT_IMPORT_SOURCE, PROJECT_NOTE_SOURCE } from "./memoryPolicy.ts";

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const MAX_FTS_TOKENS = 400;
const MAX_QUERY_FTS_TERMS = 16;
const FTS_STOP_WORDS = new Set([
  "the", "a", "an", "is", "in", "on", "to", "for", "of", "and", "or", "with", "this", "that",
  "这个", "那个", "一下", "一个", "什么", "怎么", "为什么", "可以", "现在", "然后", "因为", "所以", "就是", "还是", "已经", "没有"
]);

export type MemoryFtsRow = {
  id: string;
  scope: string;
  scope_id: string;
  source_type: string;
  kind: string;
  content: string;
  disabled: number;
};

export type MemoryFtsHit = {
  memory_id: string;
  bm25: number;
  rank: number;
};

const syncedDbs = new WeakSet<object>();

export function hasMemoryFtsTable(db: RunnerDatabase): boolean {
  return Boolean(db.sqlite.query("select 1 from sqlite_master where type='table' and name='pi_memory_fts'").get());
}

/** 构造中英文混合索引词：英文/数字词 + 中文分词 + 中文 2-gram，供 FTS5 unicode61 做 BM25。 */
export function buildMemoryFtsTokens(kind: string, content: string, maxTokens = MAX_FTS_TOKENS): string {
  const raw = `${kind}\n${content}`.toLowerCase();
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (token: string) => {
    const clean = token.trim();
    if (!clean || clean.length > 64 || FTS_STOP_WORDS.has(clean) || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };
  for (const seg of segmenter.segment(raw)) {
    if (!seg.isWordLike) continue;
    const word = seg.segment;
    if (/^[a-z0-9_]+$/i.test(word)) {
      if (word.length >= 2) push(word);
      continue;
    }
    if (/[\p{Script=Han}]/u.test(word)) {
      if (word.length >= 2) push(word);
      const chars = Array.from(word);
      for (let i = 0; i < chars.length - 1; i++) {
        push(`${chars[i]}${chars[i + 1]}`);
      }
    }
  }
  return out.slice(0, maxTokens).join(" ");
}

export function syncMemoryFtsItem(db: RunnerDatabase, item: MemoryFtsRow): void {
  if (!hasMemoryFtsTable(db)) return;
  db.sqlite.run("delete from pi_memory_fts where memory_id = ?", [item.id]);
  if (item.disabled || !item.content.trim()) return;
  const tokens = buildMemoryFtsTokens(item.kind, item.content);
  db.sqlite.run(
    "insert into pi_memory_fts (memory_id, scope, scope_id, source_type, content, tokens_text) values (?, ?, ?, ?, ?, ?)",
    [item.id, item.scope, item.scope_id, item.source_type, item.content.slice(0, 16_384), tokens]
  );
}

export function deleteMemoryFtsItem(db: RunnerDatabase, id: string): void {
  if (!hasMemoryFtsTable(db)) return;
  db.sqlite.run("delete from pi_memory_fts where memory_id = ?", [id]);
}

/** 惰性补齐尚未入索引的活跃记忆（每个 DB 连接最多扫一次，支持热迁移后自动生效）。 */
export function ensureMemoryFtsSynced(db: RunnerDatabase): number {
  if (syncedDbs.has(db) || !hasMemoryFtsTable(db)) return 0;
  try {
    const missing = db.sqlite.query<MemoryFtsRow, []>(`
      select m.id, m.scope, m.scope_id, m.source_type, m.kind, m.content, m.disabled
      from pi_memory_items m
      where m.disabled = 0 and m.content <> ''
        and not exists (select 1 from pi_memory_fts f where f.memory_id = m.id)
    `).all();
    if (missing.length > 0) {
      db.sqlite.transaction(() => {
        for (const row of missing) syncMemoryFtsItem(db, row);
      })();
    }
    syncedDbs.add(db);
    return missing.length;
  } catch {
    // 只读连接无法补写时静默降级为直接读取已有索引。
    return 0;
  }
}

export function buildFtsMatchQuery(query: string): string {
  const tokens = buildMemoryFtsTokens("", query, MAX_QUERY_FTS_TERMS).split(" ").filter(Boolean);
  if (tokens.length === 0) return "";
  return tokens.map((token) => `"${token.replace(/"/g, "")}"`).join(" OR ");
}

/**
 * 全库 FTS5 + BM25 召回（不受 512 条时间窗口限制），按 scope 与是否包含导入编码笔记过滤。
 */
export function queryMemoryFts(
  db: RunnerDatabase,
  input: {
    query: string;
    scopes: Array<{ scope: string; scopeId?: string }>;
    includeImported?: boolean;
    includeRecentSocial?: boolean;
    limit?: number;
  }
): MemoryFtsHit[] {
  if (!hasMemoryFtsTable(db)) return [];
  ensureMemoryFtsSynced(db);
  const match = buildFtsMatchQuery(input.query);
  if (!match) return [];
  const scopeClauses: string[] = [];
  const params: Array<string | number> = [match];
  for (const s of input.scopes) {
    if (s.scope === "global" && (!s.scopeId || s.scopeId === "runner")) {
      scopeClauses.push("(f.scope = 'global' and f.scope_id in ('runner', ''))");
    } else if (s.scopeId !== undefined) {
      scopeClauses.push("(f.scope = ? and f.scope_id = ?)");
      params.push(s.scope, s.scopeId);
    } else {
      scopeClauses.push("f.scope = ?");
      params.push(s.scope);
    }
  }
  if (input.includeRecentSocial) {
    scopeClauses.push("f.scope in ('inbox_chat', 'person')");
  }
  if (scopeClauses.length === 0) return [];
  const sourceClause = input.includeImported
    ? "1 = 1"
    : `f.source_type not in ('${AGENT_IMPORT_SOURCE}', '${PROJECT_NOTE_SOURCE}')`;
  const limit = Math.min(Math.max(input.limit ?? 64, 1), 200);
  params.push(limit);
  try {
    const rows = db.sqlite.query<{ memory_id: string; score: number }, Array<string | number>>(`
      select f.memory_id, bm25(pi_memory_fts, 0.0, 0.0, 0.0, 0.0, 1.0, 2.0) as score
      from pi_memory_fts f
      where pi_memory_fts match ?
        and (${scopeClauses.join(" or ")})
        and ${sourceClause}
      order by score asc
      limit ?
    `).all(...params);
    return rows.map((row, index) => ({
      memory_id: row.memory_id,
      bm25: row.score,
      rank: index + 1
    }));
  } catch {
    return [];
  }
}

/** 回滚 150 迁移的记忆减法（把 agent_memory_import 的 memory_type 还原到迁移前的值）。 */
export function rollbackAgentMemorySubtraction(db: RunnerDatabase): number {
  const rows = db.sqlite.query<{ memory_id: string; prev_memory_type: string }, []>(
    "select memory_id, prev_memory_type from pi_memory_migration_backup_150"
  ).all();
  if (rows.length === 0) return 0;
  let restored = 0;
  db.sqlite.transaction(() => {
    for (const row of rows) {
      restored += db.sqlite.run(
        "update pi_memory_items set memory_type = ? where id = ?",
        [row.prev_memory_type, row.memory_id]
      ).changes;
    }
  })();
  return restored;
}
