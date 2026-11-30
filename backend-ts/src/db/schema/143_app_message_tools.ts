import type { SqlMigration } from "../migrations.ts";

/** 手机对话里玄武一次回复调用过的工具（2026-11-30）：只记名字、一句参数摘要和结果状态，对话里折叠显示。 */
export const appMessageToolsMigration: SqlMigration = {
  id: "143_app_message_tools",
  sql: `
create table app_message_tools (
  message_id text not null,
  position integer not null,
  call_id text not null,
  name text not null,
  label text not null default '',
  state text not null,
  primary key (message_id, position)
);
`
};
