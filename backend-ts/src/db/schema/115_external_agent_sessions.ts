import type { SqlMigration } from "../migrations.ts";

/** ADR-XW-0099 2.11: claude / codex sessions started directly on a dev machine, reported by local hooks. */
export const externalAgentSessionsMigration: SqlMigration = {
  id: "115_external_agent_sessions",
  sql: `
alter table app_devices add column scope text not null default 'app';
create table external_agent_sessions (
  id text primary key,
  agent text not null,
  session_id text not null,
  device_id text not null,
  machine text not null default '',
  cwd text not null default '',
  branch text not null default '',
  title text not null default '',
  last_prompt_at text not null default '',
  last_turn_at text not null default '',
  seen_at text not null default '',
  ended_at text not null default '',
  updated_at text not null
);
create table external_agent_turns (
  session_key text not null,
  seq integer not null,
  turn_id text not null default '',
  user_text text not null default '',
  assistant_text text not null default '',
  prompted_at text not null default '',
  finished_at text not null default '',
  primary key(session_key, seq)
);
`
};
