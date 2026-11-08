import type { SqlMigration } from "../migrations.ts";

/** Exact installer-confirmed provenance; historical rotations are never inferred. */
export const sessionHookReplacementsMigration: SqlMigration = {
  id: "119_session_hook_replacements",
  sql: `alter table app_devices add column replaced_by text not null default '';`
};
