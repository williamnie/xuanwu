import type { SqlMigration } from "../migrations.ts";

/** 旧默认 30 视为未自定义；迁移后用户仍可主动设回 30。 */
export const inboxAutonomyUnlimitedMigration: SqlMigration = {
  id: "126_inbox_autonomy_unlimited",
  sql: `
    update app_preferences
    set value=json_set(value, '$.daily_cap', null),
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    where key='inbox.autonomy.settings' and json_valid(value)
      and json_extract(value, '$.daily_cap')=30;
  `
};
