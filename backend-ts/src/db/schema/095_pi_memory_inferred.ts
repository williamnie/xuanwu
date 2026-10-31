import type { SqlMigration } from "../migrations.ts";

/**
 * TD-4：推断记忆的到期与受管标记。默认空串、不回填；authority 列是自由文本，
 * 新值 source_inferred 不需要改表。
 */
export const piMemoryInferredMigration: SqlMigration = {
  id: "095_pi_memory_inferred",
  sql: `
alter table pi_memory_items add column expires_at text not null default '';
alter table pi_memory_items add column managed_by text not null default '';
`
};
