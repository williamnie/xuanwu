import type { SqlMigration } from "../migrations.ts";

export const inboxManualQueueMigration: SqlMigration = {
  id: "106_inbox_manual_queue",
  sql: `
alter table inbox_chats add column manual_queued integer not null default 0 check(manual_queued in (0,1));
create index idx_inbox_chats_manual_due on inbox_chats(state, due_at) where manual_queued=1;
`
};
