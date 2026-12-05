import type { SqlMigration } from "../migrations.ts";

/**
 * v0.4.0 M2.3：记忆做减法 + 混合检索底座。
 *
 * 1. 把导入的编码笔记（source_type = 'agent_memory_import'）从个人记忆（memory_type = 'user'）
 *    移归项目上下文（memory_type = 'project'）；数据一条不删，原字段记在备份表，随时可回滚。
 * 2. 新建 SQLite FTS5 全文检索表 pi_memory_fts（配合 unicode61 + 应用层中英文分词列 tokens_text），
 *    供混合检索做全库 BM25 召回，突破 512 条时间窗口限制。
 */
export const memorySubtractionAndFtsMigration: SqlMigration = {
  id: "150_memory_subtraction_and_fts",
  sql: `
create table if not exists pi_memory_migration_backup_150 (
  memory_id text primary key,
  prev_memory_type text not null,
  prev_scope text not null,
  prev_scope_id text not null,
  prev_disabled integer not null,
  migrated_at text not null
);

insert or ignore into pi_memory_migration_backup_150 (
  memory_id, prev_memory_type, prev_scope, prev_scope_id, prev_disabled, migrated_at
)
select id, memory_type, scope, scope_id, disabled, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
from pi_memory_items
where source_type = 'agent_memory_import' and memory_type <> 'project';

update pi_memory_items
set memory_type = 'project'
where source_type = 'agent_memory_import' and memory_type <> 'project';

create virtual table if not exists pi_memory_fts using fts5(
  memory_id unindexed,
  scope unindexed,
  scope_id unindexed,
  source_type unindexed,
  content,
  tokens_text,
  tokenize = 'unicode61'
);
`
};
