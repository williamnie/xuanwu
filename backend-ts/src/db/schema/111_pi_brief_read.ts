import type { SqlMigration } from "../migrations.ts";

/** 待我处理顶部的简报卡片可以点"已读"收成一行；下一份简报出来再完整显示。 */
export const piBriefReadMigration: SqlMigration = {
  id: "111_pi_brief_read",
  sql: `
alter table pi_briefs add column read_at text not null default '';
`
};
