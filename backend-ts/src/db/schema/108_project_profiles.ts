import type { SqlMigration } from "../migrations.ts";

/**
 * TD-10：项目名片。每个项目一行，fields_json 是各字段的值、来源（inferred / user）、是否已确认、把握、证据与待采用的建议。
 * Pi 起草只改未确认字段；已确认字段的不同值进 suggestion，由用户决定。
 */
export const projectProfilesMigration: SqlMigration = {
  id: "108_project_profiles",
  sql: `
create table if not exists project_profiles (
  project_id text primary key,
  fields_json text not null default '{}',
  revision integer not null default 1,
  drafted_at text not null default '',
  draft_model text not null default '',
  draft_notes_json text not null default '[]',
  created_at text not null,
  updated_at text not null
);
`
};
