import type { SqlMigration } from "../migrations.ts";

export const projectionPayloadRefIndexMigration: SqlMigration = {
  id: "116_projection_payload_ref_index",
  sql: `create index if not exists idx_event_summary_projection_compact_payload on event_summary_projection_compact(payload_ref);`
};
