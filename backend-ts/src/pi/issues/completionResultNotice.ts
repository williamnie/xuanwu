import type { RunnerDatabase } from "../../db/database.ts";
import type { Issue } from "../../db/repositories/issues.ts";
import { sendContactMessage } from "../contact/contactDelivery.ts";
import { redactSensitiveText } from "../../util/redact.ts";

/**
 * 任务做完时把结果告诉主人（不是「issue #N done」）。只在验收写了 result_summary 时发；
 * 来自外部消息、会起草回复的任务由 completionReply 发合并后的那一条，不在这里重复。
 */
export function notifyCompletionResult(db: RunnerDatabase, issue: Issue, result: string, fingerprint: string): void {
  const text = result.trim();
  if (!text) return;
  sendContactMessage(db, {
    kind: "pi_user_notice",
    idempotencyKey: `issue-result:${issue.id}:${fingerprint.slice(0, 16)}`,
    text: redactSensitiveText(`#${issue.id} ${issue.title} 做完了：${text}`),
    summary: `#${issue.id} 做完了`,
    issueID: issue.id,
    projectID: issue.project_id
  });
}
