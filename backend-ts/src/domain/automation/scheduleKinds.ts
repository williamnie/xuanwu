import { REMINDER_NOTIFY_WORKFLOW_REF } from "../../pi/reminders/reminderContract.ts";
import type { AutomationDefinition, VersionedAutomationTrigger } from "./contracts.ts";
import { issueScheduleEnqueueNamespace } from "./contracts.ts";

/**
 * 定时任务只决定「什么时候」，「做什么」一律落到 Issue（提醒除外）：
 * - issue_once：到点把一个已有 Issue 按正常流程入队。
 * - recurring_issue：按 cron 周期新建一个 Issue 并入队，排队、节点、验收与手建 Issue 一致。
 * - reminder：到点只通知用户，不建 Issue。
 * 类型由 workflow_ref 显式区分，不再靠触发器形状猜。
 */
export const ISSUE_ENQUEUE_WORKFLOW_REF = "workflow:issue-enqueue@1";
export const RECURRING_ISSUE_WORKFLOW_REF = "workflow:issue-recurring@1";
const LEGACY_IMPLEMENT_WORKFLOW_REF = "workflow:implement@1";

export type ScheduleKind = "issue_once" | "recurring_issue" | "reminder" | "legacy";

export function scheduleKind(
  automation: Pick<AutomationDefinition, "id" | "idempotency_namespace" | "workflow_ref">,
  trigger: Pick<VersionedAutomationTrigger, "type" | "config"> | null
): ScheduleKind {
  if (automation.workflow_ref === REMINDER_NOTIFY_WORKFLOW_REF) return "reminder";
  if (automation.workflow_ref === RECURRING_ISSUE_WORKFLOW_REF && trigger?.type === "cron") return "recurring_issue";
  const target = scheduledIssueID(trigger);
  if (target && automation.workflow_ref === ISSUE_ENQUEUE_WORKFLOW_REF) return "issue_once";
  // dc4240bb 之前保存的一次性入队记录，迁移前仍按命名空间识别。
  if (target && automation.workflow_ref === LEGACY_IMPLEMENT_WORKFLOW_REF &&
      automation.idempotency_namespace === issueScheduleEnqueueNamespace(target, automation.id as `automation:${string}`)) {
    return "issue_once";
  }
  return "legacy";
}

export function scheduledIssueID(trigger: Pick<VersionedAutomationTrigger, "type" | "config"> | null): number {
  if (trigger?.type !== "manual") return 0;
  const id = (trigger.config as { target_issue_id?: number }).target_issue_id;
  return Number.isSafeInteger(id) && Number(id) > 0 ? Number(id) : 0;
}

/** 错过时间也执行一次的定时任务：提醒、定时入队、周期任务。 */
export function catchesUpMissedRuns(workflowRef: string): boolean {
  return workflowRef === REMINDER_NOTIFY_WORKFLOW_REF || workflowRef === ISSUE_ENQUEUE_WORKFLOW_REF ||
    workflowRef === RECURRING_ISSUE_WORKFLOW_REF;
}
