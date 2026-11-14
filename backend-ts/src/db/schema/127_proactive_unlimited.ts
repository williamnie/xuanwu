import type { SqlMigration } from "../migrations.ts";

/** 旧默认值视为未自定义；只迁移一次，之后仍可手动设回 12 / 30。 */
export const proactiveUnlimitedMigration: SqlMigration = {
  id: "127_proactive_unlimited",
  sql: `
    update app_preferences
    set value=json_set(value, '$.proactive.event_daily_limit', null),
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    where key='pi.contact.settings' and json_valid(value)
      and json_extract(value, '$.proactive.event_daily_limit')=12;
    update app_preferences
    set value=json_set(value, '$.proactive.event_min_gap_minutes', null),
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    where key='pi.contact.settings' and json_valid(value)
      and json_extract(value, '$.proactive.event_min_gap_minutes')=30;
  `
};
