import type { Database as SQLiteDatabase } from "bun:sqlite";
import type { SqlMigration } from "../migrations.ts";
import { addColumn } from "../sql.ts";

/** Add fail-closed actor/action columns for databases that already applied 071. */
export const imInteractionBindingConstraintsMigration: SqlMigration = {
  id: "072_im_interaction_binding_constraints",
  sql: "",
  apply(sqlite) {
    addColumn(sqlite, "actions_json", "text not null default '[]'");
    addColumn(sqlite, "actor_id", "text not null default ''");
    addColumn(sqlite, "actor_open_id", "text not null default ''");
    return undefined;
  }
};
