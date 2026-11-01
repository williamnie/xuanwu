import type { SqlMigration } from "../migrations.ts";

/**
 * TD-1 10.4：代回复影子评测。每个被分拣的段（applied / skipped 的 run）一行：
 * Pi 的草稿（或无草稿）与同会话 30 分钟内本人回复的比对结果。只做统计，不触发任何动作。
 */
export const inboxReplyShadowMigration: SqlMigration = {
  id: "099_inbox_reply_shadow",
  sql: `
create table if not exists inbox_reply_shadow (
  id integer primary key autoincrement,
  triage_run_id integer not null unique,
  inbox_chat_id integer not null,
  source text not null,
  person_key text not null default '',
  decision_id integer not null default 0,
  conclusion text not null default '',
  proposal_id text not null default '',
  draft text not null default '',
  draft_at text not null default '',
  anchor_event_id integer not null default 0,
  anchor_at text not null default '',
  self_event_id integer not null default 0,
  self_reply_at text not null default '',
  outcome text not null default 'pending',
  judge_status text not null default '',
  judge_model text not null default '',
  judge_json text not null default '{}',
  user_handling text not null default '',
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index if not exists idx_inbox_reply_shadow_outcome on inbox_reply_shadow(outcome, anchor_at);
create index if not exists idx_inbox_reply_shadow_chat on inbox_reply_shadow(inbox_chat_id, id desc);
`
};
