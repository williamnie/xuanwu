import type { SqlMigration } from "../migrations.ts";

/** 停用会话绑定建议；仅关闭尚未处理的历史条目，保留已处理记录。 */
export const retireInboxProjectSuggestionsMigration: SqlMigration = {
  id: "124_retire_inbox_project_suggestions",
  sql: `update attention_inbox_items
    set status='ignored', updated_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    where primary_intent='inbox_project_binding_suggestion' and status='new';`
};
