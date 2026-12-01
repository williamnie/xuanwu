import type { RunnerDatabase } from "../db/database.ts";
import { appendRunEvent, getClaimedRun } from "../db/repositories/automationSchedulerStorage.ts";
import { enqueueIssue } from "../db/repositories/issueActions.ts";
import { createIssue, ISSUE_TITLE_MAX_RUNES } from "../db/repositories/issueCreate.ts";
import { getIssue } from "../db/repositories/issues.ts";
import { zonedParts } from "../schedule/cronSchedule.ts";
import type { AutomationExecutor } from "./automationScheduler.ts";
import { startProjectLoop, type ProjectLoopRuntime } from "./projectLoopManager.ts";
import { bt } from "../i18n/text.ts";

const CREATED_EVENT = "automation.issue_created.v1";
const OPEN_STATUSES = new Set(["triage", "todo", "in_progress", "needs_user"]);

/**
 * 周期任务到点：按模板新建一个 Issue 并入队，之后排队、节点、验收与手建 Issue 一致。
 * 新建、入队与回执同一事务提交；重放同一 Run 只会找回已建的 Issue。
 * 上一次产生的 Issue 还没结束时跳过本次，避免周期任务越积越多。
 */
export function createScheduledRecurringIssue(
  { automation, database, run, now, trigger }: Parameters<AutomationExecutor>[0],
  runtime: ProjectLoopRuntime
) {
  if (trigger.type !== "cron") throw new Error("recurring schedule requires a cron trigger");
  const projectID = automation.owner.kind === "project" ? automation.owner.project_id : "";
  if (!projectID) throw new Error("recurring schedule requires a project");
  const config = trigger.config;
  const result = database.transaction(() => {
    if (!getClaimedRun(database, run.run_id, run.lease_token)) throw new Error("automation lease is no longer current");
    const existing = issueCreatedByRun(database, run.run_id);
    if (existing) {
      const issue = getIssue(database, existing);
      return { outcome: "succeeded" as const, detail: createdDetail(existing), issueID: existing, wake: issue?.status === "todo" };
    }
    const previous = latestOpenIssue(database, automation.id);
    if (previous) {
      return { outcome: "skipped" as const, detail: bt("b.runner.scheduledRecurringIssue.1", { previous }), issueID: previous, wake: false };
    }
    const issue = createIssue(database, {
      description: issueDescription(config.task_goal ?? "", automation.name, run.scheduled_for, config.timezone),
      project_id: projectID,
      status: "triage",
      title: issueTitle(config.task_title || automation.name, run.scheduled_for, config.timezone)
    }, { createdEventPayload: { automation_id: automation.id, automation_run_id: run.run_id, source: "recurring_schedule" } });
    enqueueIssue(database, issue.id);
    appendRunEvent(database, run, CREATED_EVENT, now, createdDetail(issue.id));
    return { outcome: "succeeded" as const, detail: createdDetail(issue.id), issueID: issue.id, wake: true };
  }).immediate();
  if (result.wake) startProjectLoop(runtime, projectID);
  return { outcome: result.outcome, detail: result.detail, issue_id: result.issueID };
}

/** 周期任务产生过的 Issue（新到旧）。 */
export function listRecurringScheduleIssueIDs(database: RunnerDatabase, automationID: string, limit = 20): number[] {
  return database.sqlite.query<{ issue_id: number }, [string, number]>(`select issue_id from issue_events
    where type='issue.created' and json_valid(payload) and json_extract(payload, '$.automation_id')=?
    order by issue_id desc limit ?`).all(automationID, limit).map(row => row.issue_id);
}

function issueCreatedByRun(database: RunnerDatabase, runID: string): number {
  const row = database.sqlite.query<{ issue_id: number }, [string]>(`select issue_id from issue_events
    where type='issue.created' and json_valid(payload) and json_extract(payload, '$.automation_run_id')=? limit 1`).get(runID);
  return row?.issue_id ?? 0;
}

function latestOpenIssue(database: RunnerDatabase, automationID: string): number {
  for (const id of listRecurringScheduleIssueIDs(database, automationID, 5)) {
    const issue = getIssue(database, id);
    if (issue && OPEN_STATUSES.has(issue.status)) return id;
  }
  return 0;
}

function createdDetail(issueID: number): string { return bt("b.runner.scheduledRecurringIssue.2", { issueID }); }

function issueTitle(base: string, scheduledFor: string, timezone: string): string {
  const suffix = ` · ${slotLabel(scheduledFor, timezone)}`;
  const room = ISSUE_TITLE_MAX_RUNES - [...suffix].length;
  return [...base.trim()].slice(0, Math.max(1, room)).join("") + suffix;
}

function issueDescription(goal: string, name: string, scheduledFor: string, timezone: string): string {
  return [
    goal.trim(),
    "",
    "---",
    bt("b.runner.scheduledRecurringIssue.3", { name, slotLabel: slotLabel(scheduledFor, timezone), timezone })
  ].join("\n").trim();
}

function slotLabel(value: string, timezone: string): string {
  const parts = zonedParts(new Date(value), timezone);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(parts.month)}-${pad(parts.day)} ${pad(parts.hour)}:${pad(parts.minute)}`;
}
