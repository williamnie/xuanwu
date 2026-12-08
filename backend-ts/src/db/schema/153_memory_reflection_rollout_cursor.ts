import type { SqlMigration } from "../migrations.ts";

export const memoryReflectionRolloutCursorMigration: SqlMigration = {
  id: "153_memory_reflection_rollout_cursor",
  sql: `
update pi_memory_reflection_cursor
set event_id = max(event_id, (select coalesce(max(id), 0) from issue_events))
where id = 1;
`
};
