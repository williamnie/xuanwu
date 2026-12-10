import type { SqlMigration } from "../migrations.ts";

/** 续聊等授权时 agent 原生的授权请求（ApprovalPrompt JSON）；不在等时为空串（app/sessionContinuationStore.ts）。 */
export const continuationApprovalsMigration: SqlMigration = {
  id: "157_continuation_approvals",
  sql: `alter table external_agent_messages add column approval_json text not null default '';`
};
