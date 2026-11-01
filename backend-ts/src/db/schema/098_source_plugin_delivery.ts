import type { SqlMigration } from "../migrations.ts";

/**
 * TD-2 5.4 / 6 / 7.4：插件事件的来源标记与插件代发的 outbox 行。
 * - external_events.origin：'' = 插件实时推送；`history` = history 读回（含断档补拉）；
 *   `xuanwu_sent` = 玄武经插件 send 代发后渠道推回的回声。
 * - sync_outbox 复用现有表，`operation_kind='source_plugin_send'`，幂等键唯一。
 */
export const sourcePluginDeliveryMigration: SqlMigration = {
  id: "098_source_plugin_delivery",
  sql: `
alter table external_events add column origin text not null default '';
create unique index if not exists ux_sync_outbox_source_plugin_send_dedupe
  on sync_outbox(source, operation_kind, dedupe_key)
  where operation_kind='source_plugin_send' and dedupe_key<>'';
create index if not exists idx_sync_outbox_provider_ref
  on sync_outbox(source, operation_kind, provider_request_ref)
  where provider_request_ref<>'';
`
};
