import type { SqlMigration } from "../migrations.ts";

/** ADR-XW-0103 §7.4：强设定——用户亲口说的「以后这种你直接做 / 先问我 / 不用管」。只有用户能写。 */
export const standingInstructionsMigration: SqlMigration = {
  id: "146_standing_instructions",
  sql: `
create table standing_instructions (
  id integer primary key autoincrement,
  person_key text not null,
  person_name text not null default '',
  message_kind text not null,
  project_id text not null default '',
  action_label text not null default '',
  mode text not null check (mode in ('auto', 'ask', 'ignore')),
  user_words text not null default '',
  active integer not null default 1,
  uses integer not null default 0,
  last_used_at text not null default '',
  updated_by text not null,
  created_at text not null,
  updated_at text not null
);
create unique index idx_standing_instructions_active on standing_instructions(person_key, message_kind, project_id) where active=1;
`
};
