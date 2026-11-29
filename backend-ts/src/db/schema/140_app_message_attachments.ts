import type { SqlMigration } from "../migrations.ts";

/** 手机上发给玄武的附件（2026-11-28）：一句话最多 10 个图片或文件，按顺序记下 upload id，对话记录据此显示。 */
export const appMessageAttachmentsMigration: SqlMigration = {
  id: "140_app_message_attachments",
  sql: `
create table app_message_attachments (
  message_id text not null,
  position integer not null,
  upload_id text not null,
  primary key (message_id, position)
);
`
};
