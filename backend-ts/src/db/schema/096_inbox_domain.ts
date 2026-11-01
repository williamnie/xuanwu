import type { SqlMigration } from "../migrations.ts";

/**
 * TD-1 第 4 节：Inbox 会话、对方、分拣运行与结论；external_events 增加可索引的归属列。
 * 现有事件不回填：inbox_chat_id=0 的事件继续走旧 intake 路径。
 */
export const inboxDomainMigration: SqlMigration = {
  id: "096_inbox_domain",
  sql: `
create table if not exists inbox_chats (
  id integer primary key autoincrement,
  source text not null,
  chat_key text not null,
  thread_key text not null default '',
  chat_type text not null default 'direct',
  label text not null default '',
  reply_target_json text not null default '{}',
  tier_override text not null default '',
  project_id text not null default '',
  project_binding text not null default 'none',
  state text not null default 'idle',
  cursor_event_id integer not null default 0,
  pending_since text not null default '',
  last_event_at text not null default '',
  last_self_at text not null default '',
  due_at text not null default '',
  attempts integer not null default 0,
  last_error text not null default '',
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unique(source, chat_key, thread_key)
);
create index if not exists idx_inbox_chats_due on inbox_chats(state, due_at);

create table if not exists inbox_people (
  id integer primary key autoincrement,
  source text not null,
  person_key text not null,
  display_name text not null default '',
  tier_override text not null default '',
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unique(source, person_key)
);

create table if not exists inbox_triage_runs (
  id integer primary key autoincrement,
  inbox_chat_id integer not null,
  bundle_id integer not null default 0,
  first_event_id integer not null,
  last_event_id integer not null,
  trigger text not null,
  prefilter_json text not null default '{}',
  model text not null default '',
  prompt_version text not null,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  output_json text not null default '{}',
  status text not null default 'running',
  error text not null default '',
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

create table if not exists inbox_decisions (
  id integer primary key autoincrement,
  triage_run_id integer not null,
  inbox_chat_id integer not null,
  conclusion text not null,
  reason text not null default '',
  purpose text not null default '',
  event_ids_json text not null,
  project_id text not null default '',
  proposal_id text not null default '',
  attention_item_id integer not null default 0,
  memory_ids_json text not null default '[]',
  status text not null default 'active',
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index if not exists idx_inbox_decisions_chat on inbox_decisions(inbox_chat_id, id desc);

alter table external_events add column inbox_chat_id integer not null default 0;
alter table external_events add column sender_key text not null default '';
alter table external_events add column is_self integer not null default 0;
alter table external_events add column inbox_status text not null default '';
alter table external_events add column inbox_decision_id integer not null default 0;
create index if not exists idx_external_events_inbox_chat on external_events(inbox_chat_id, id);
`
};
