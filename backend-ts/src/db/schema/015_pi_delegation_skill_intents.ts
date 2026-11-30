import type { Database as SQLiteDatabase } from "bun:sqlite";
import type { SqlMigration } from "../migrations.ts";
import { delegationColumns } from "./016_pi_delegation_mcp_allowlist.ts";

export const piDelegationSkillIntentsMigration: SqlMigration = {
  id: "015_pi_delegation_skill_intents",
  sql: "",
  apply(sqlite) {
    addDelegationColumn(sqlite, "allowed_skill_intents_json", "'[]'");
  }
};

function addDelegationColumn(sqlite: SQLiteDatabase, name: string, fallback: string): void {
  if (delegationColumns(sqlite).has(name)) return;
  sqlite.run(`alter table pi_delegations add column ${name} text not null default ${fallback}`);
}
