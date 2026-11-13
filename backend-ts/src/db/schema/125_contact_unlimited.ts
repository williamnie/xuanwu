import type { SqlMigration } from "../migrations.ts";

/** 旧默认值视为未自定义；迁移后用户仍可主动设回 100 / 3。 */
export const contactUnlimitedMigration: SqlMigration = {
  id: "125_contact_unlimited",
  sql: `
    update app_preferences
    set value=json_set(value, '$.daily_limit', null),
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    where key='pi.contact.settings' and json_valid(value)
      and json_extract(value, '$.daily_limit')=100;
    update app_preferences
    set value=json_set(value, '$.urgent_per_day', null),
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    where key='pi.contact.settings' and json_valid(value)
      and json_extract(value, '$.urgent_per_day')=3;
  `
};
