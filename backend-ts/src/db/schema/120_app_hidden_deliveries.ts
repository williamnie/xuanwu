import type { SqlMigration } from "../migrations.ts";

export const appHiddenDeliveriesMigration: SqlMigration = {
  id: "120_app_hidden_deliveries",
  sql: `
    alter table app_card_state add column hidden_handoff_id text;
    alter table app_card_state add column hidden_handoff_revision integer;
  `
};
