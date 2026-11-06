import type { SqlMigration } from "../migrations.ts";
export const appRunsMigration: SqlMigration = {
  id: "113_app_runs",
  sql: `
create table app_run_access(run_id text primary key,last_seen_at text not null);
create table app_run_messages(
 id text primary key,run_id text not null,text text not null,mode text not null,
 state text not null,created_at text not null,updated_at text not null,error text not null default '',
 noted_at text not null default '',memory_id text not null default '',undone_at text not null default ''
);
create index app_run_messages_queue on app_run_messages(state,created_at);
create index app_run_messages_run on app_run_messages(run_id,created_at);
create table app_followups(issue_id integer primary key,proposal_id text not null);
create table app_run_deferred_outcomes(run_id text primary key,provider text not null,turn_id text not null,outcome text not null);
create table app_chat_plan(id integer primary key,text text not null);
create table app_plans(proposal_id text primary key,provider text not null,acceptance text not null,followup integer not null default 0,parent_run_id text not null default '',parent_summary text not null default '');
`,
};
