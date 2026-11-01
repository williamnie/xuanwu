import type { SqlMigration } from "../migrations.ts";

/**
 * TD-3 第 4 节：Inbox 放权规则表（只能由用户改 mode），以及提案来源标记 `origin`（5.3：Inbox 提案
 * 的授权不从 payload 读，靠这一列识别）。
 */
export const inboxAutonomyRulesMigration: SqlMigration = {
  id: "100_inbox_autonomy_rules",
  sql: `
create table if not exists pi_autonomy_rules (
  id integer primary key autoincrement,
  action_type text not null,
  source text not null,
  scope_kind text not null,
  scope_key text not null,
  origin text not null default 'external',
  mode text not null default 'ask',
  label text not null default '',
  streak integer not null default 0,
  approved_count integer not null default 0,
  rejected_count integer not null default 0,
  auto_runs integer not null default 0,
  suggested_at text not null default '',
  memory_item_id text not null default '',
  updated_by text not null default '',
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unique(action_type, source, scope_kind, scope_key, origin)
);
create index if not exists idx_pi_autonomy_rules_mode on pi_autonomy_rules(mode, id);

alter table pi_action_proposals add column origin text not null default '';
`
};
