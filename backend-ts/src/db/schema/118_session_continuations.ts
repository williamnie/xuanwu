import type { SqlMigration } from "../migrations.ts";

export const sessionContinuationsMigration: SqlMigration = {
  id: "118_session_continuations",
  sql: `
create table external_agent_messages (
  id text primary key,
  session_key text not null,
  client_message_id text not null,
  device_id text not null,
  cwd text not null,
  text text not null,
  status text not null default 'sending',
  reason text not null default '',
  turn_seq integer not null default 0,
  native_turn_id text not null default '',
  native_prompt_seen integer not null default 0,
  native_stop_seen integer not null default 0,
  created_at text not null,
  updated_at text not null,
  unique(session_key, client_message_id)
);
create index external_agent_messages_pending on external_agent_messages(session_key,status);
create table external_agent_report_receipts (
  id text primary key,
  received_at text not null
);
create index external_agent_report_receipts_age on external_agent_report_receipts(received_at);
`
};
