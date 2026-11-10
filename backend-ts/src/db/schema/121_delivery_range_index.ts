import type { SqlMigration } from "../migrations.ts";

export const deliveryRangeIndexMigration: SqlMigration = {
  id: "121_delivery_range_index",
  sql: "create index if not exists idx_issue_runs_ended_at on issue_runs(ended_at) where ended_at<>''"
};
