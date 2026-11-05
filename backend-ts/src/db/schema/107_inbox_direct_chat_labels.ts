import type { SqlMigration } from "../migrations.ts";

/**
 * 钉钉插件 0.4.0 及以前把单聊名字写成「张三（单聊）」，页面再按 chat_type 补一个「单聊」，显示成「张三（单聊）（单聊）」。
 * 插件改为只给对方名字后，已有会话的名字只在对方再发消息时才刷新；这里一次性去掉旧后缀。
 */
export const inboxDirectChatLabelsMigration: SqlMigration = {
  id: "107_inbox_direct_chat_labels",
  sql: `
update inbox_chats
set label = substr(label, 1, length(label) - length('（单聊）'))
where chat_type = 'direct' and length(label) > length('（单聊）') and substr(label, -length('（单聊）')) = '（单聊）';
`
};
