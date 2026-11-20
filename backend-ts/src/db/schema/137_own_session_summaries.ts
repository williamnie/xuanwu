import type { SqlMigration } from "../migrations.ts";

/** ADR-XW-0102 §3：用户自开的 claude / codex 会话，每个会话一份"这件事干了啥"。 */
export const ownSessionSummariesMigration: SqlMigration = {
  id: "137_own_session_summaries",
  sql: `create table own_session_summaries (
    session_key text primary key,
    agent text not null,
    machine text not null default '',
    cwd text not null default '',
    branch text not null default '',
    project_id text not null default '',
    headline text not null default '',
    summary text not null default '',
    status text not null default 'in_progress' check (status in ('in_progress', 'done', 'blocked')),
    people_json text not null default '[]',
    covered_seq integer not null default 0,
    excluded integer not null default 0,
    started_at text not null default '',
    last_turn_at text not null default '',
    generated_by text not null default 'rule' check (generated_by in ('rule', 'model')),
    updated_at text not null
  );
  create index own_session_summaries_last_turn on own_session_summaries(excluded, last_turn_at);`
};
