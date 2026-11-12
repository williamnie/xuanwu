import type { SqlMigration } from "../migrations.ts";

/** 会话与项目没有天然关系；清掉历史绑定，保留兼容列，不转成记忆。 */
export const clearInboxChatProjectBindingsMigration: SqlMigration = {
  id: "123_clear_inbox_chat_project_bindings",
  sql: "update inbox_chats set project_binding='none', project_id='' where project_binding='user_bound';"
};
