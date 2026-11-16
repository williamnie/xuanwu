import type { SqlMigration } from "../migrations.ts";

export const piMemoryRecentSocialMigration: SqlMigration = {
  id: "132_pi_memory_recent_social",
  sql: `create index idx_pi_memory_recent_social on pi_memory_items(updated_at)
    where scope in ('inbox_chat', 'person');`
};
