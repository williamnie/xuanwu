import type { SqlMigration } from "../migrations.ts";

/**
 * ADR-XW-0098 2.6：提醒到期只触达用户。native Automation 仍是触发与租约的权威，
 * 提醒的内容与证据存在这里（automation 定义没有 payload），到期由提醒执行器写 Attention 并按用户配置的路由推送。
 */
export const piRemindersMigration: SqlMigration = {
  id: "101_pi_reminders",
  sql: `
create table if not exists pi_reminders (
  id integer primary key autoincrement,
  automation_id text not null unique,
  pi_action_id text not null default '',
  title text not null,
  summary text not null default '',
  due_at text not null,
  source text not null default '',
  project_id text not null default '',
  inbox_chat_id integer not null default 0,
  evidence_refs_json text not null default '[]',
  status text not null default 'scheduled',
  attention_item_id integer not null default 0,
  notification_outbox_id integer not null default 0,
  delivered_at text not null default '',
  delivery_detail text not null default '',
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index if not exists idx_pi_reminders_status on pi_reminders(status, due_at);
`
};
