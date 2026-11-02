import type { SqlMigration } from "../migrations.ts";

/**
 * TD-9 第 4.2 节：从本机 Codex / Claude Code 记忆目录扫描出的导入候选。
 *
 * 每次扫描按 (origin, file, section, content_hash) 合并；new / blocked 行在源里消失后删除，
 * imported / ignored 行永久保留，用于"已忽略的同一内容不再出现"。
 */
export const piMemoryImportCandidatesMigration: SqlMigration = {
  id: "104_pi_memory_import_candidates",
  sql: `
create table if not exists pi_memory_import_candidates (
  id integer primary key autoincrement,
  origin text not null,
  file text not null,
  section text not null default '',
  content_hash text not null,
  content text not null,
  suggested_kind text not null,
  project_hint text not null default '',
  status text not null default 'new',
  block_reason text not null default '',
  memory_id text not null default '',
  scanned_at text not null,
  unique(origin, file, section, content_hash)
);
create index if not exists idx_pi_memory_import_candidates_hash on pi_memory_import_candidates(origin, content_hash);
create index if not exists idx_pi_memory_import_candidates_status on pi_memory_import_candidates(status);
`
};
