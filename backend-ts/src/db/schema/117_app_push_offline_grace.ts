import type { SqlMigration } from "../migrations.ts";
export const appPushOfflineGraceMigration: SqlMigration = {
  id: "117_app_push_offline_grace",
  sql: `
alter table app_devices add column offline_since integer not null default 0;
-- Recover cards consumed by the old foreground policy, without replaying attempts.
update app_push_cards set pending=1
where (kind='decide' or (kind='delivered' and id like 'agent_session:%'))
  and not exists(select 1 from app_push_deliveries d where d.card_id=app_push_cards.id)
  and not exists(select 1 from app_push_audit a where a.card_id=app_push_cards.id);
`
};
