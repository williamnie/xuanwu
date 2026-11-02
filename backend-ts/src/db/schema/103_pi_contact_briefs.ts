import type { SqlMigration } from "../migrations.ts";

/**
 * TD-6 第 6 节：联系我的短号与早晚报。
 *
 * - `pi_contact_refs`：短号（1~999 循环）→ 待决事项引用（`proposal:<id>` 或 `pi_action:<id>`），7 天有效。
 * - `pi_briefs`：早报 / 晚报 / 手动简报，存事实 JSON、正文、生成方式与投递结果。
 */
export const piContactBriefsMigration: SqlMigration = {
  id: "103_pi_contact_briefs",
  sql: `
create table if not exists pi_contact_refs (
  short_no integer not null,
  action_id text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at text not null,
  primary key (short_no)
);
create index if not exists idx_pi_contact_refs_action on pi_contact_refs(action_id, expires_at);

create table if not exists pi_briefs (
  id integer primary key autoincrement,
  kind text not null,
  window_start text not null,
  window_end text not null,
  facts_json text not null,
  body text not null,
  generated_by text not null,
  delivery_status text not null default '',
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index if not exists idx_pi_briefs_kind on pi_briefs(kind, created_at);
`
};
