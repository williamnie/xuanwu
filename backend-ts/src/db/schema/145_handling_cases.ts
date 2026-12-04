import type { SqlMigration } from "../migrations.ts";

/** ADR-XW-0103 §5：先例——谁发来哪类消息、用户最后做了什么。一条分拣结论最多一行。 */
export const handlingCasesMigration: SqlMigration = {
  id: "145_handling_cases",
  sql: `
create table handling_cases (
  id integer primary key autoincrement,
  decision_id integer not null unique,
  inbox_chat_id integer not null,
  person_key text not null default '',
  project_id text not null default '',
  message_kind text not null default '',
  features_json text not null default '{}',
  event_ids_json text not null default '[]',
  excerpt text not null default '',
  triage_conclusion text not null default '',
  action_label text not null default '',
  outcome_source text not null default '',
  evidence_refs_json text not null default '[]',
  certainty text not null default '',
  state text not null default 'unknown' check (state in ('settled', 'unknown')),
  excluded integer not null default 0,
  occurred_at text not null,
  settled_at text not null
);
create index idx_handling_cases_person on handling_cases(person_key, occurred_at desc) where state='settled' and excluded=0;
create index idx_handling_cases_chat on handling_cases(inbox_chat_id, occurred_at desc) where state='settled' and excluded=0;
`
};
