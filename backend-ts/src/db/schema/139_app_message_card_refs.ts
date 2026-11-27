import type { SqlMigration } from "../migrations.ts";

/** 手机上带卡片引用的发言：记下引用的是哪张卡和当时的卡片内容，供对话记录展示和后续追问沿用。 */
export const appMessageCardRefsMigration: SqlMigration = {
  id: "139_app_message_card_refs",
  sql: `
create table app_message_card_refs (
  message_id text primary key,
  card_id text not null,
  title text not null,
  context text not null,
  created_at text not null
);
`
};
