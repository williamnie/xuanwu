import type { SqlMigration } from "../migrations.ts";

/**
 * TD-2 第 9.1 节：来源插件实例。第一版每个插件一个实例（id = plugin_id），
 * 表结构留出 id 与 plugin_id 分开，以便以后支持多账号。
 */
export const sourcePluginsMigration: SqlMigration = {
  id: "097_source_plugins",
  sql: `
create table if not exists source_plugins (
  id text primary key,
  plugin_id text not null,
  version text not null,
  origin text not null,
  host text not null default 'local',
  enabled integer not null default 0,
  settings_json text not null default '{}',
  secret_refs_json text not null default '{}',
  cursor text not null default '',
  health_json text not null default '{}',
  gap_json text not null default '[]',
  installed_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
`
};
