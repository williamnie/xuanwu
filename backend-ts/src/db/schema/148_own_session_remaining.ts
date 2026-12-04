import type { SqlMigration } from "../migrations.ts";

/** ADR-XW-0103 §6.2：会话停在一半时「还差什么」，早报用。 */
export const ownSessionRemainingMigration: SqlMigration = {
  id: "148_own_session_remaining",
  sql: "alter table own_session_summaries add column remaining text not null default '';"
};
