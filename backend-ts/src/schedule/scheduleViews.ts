import type { RunnerDatabase } from "../db/database.ts";
import { getAutomationTrigger } from "../db/repositories/automations.ts";
import { mapClaimedRun } from "../db/repositories/automationSchedulerStorage.ts";
import { getIssue } from "../db/repositories/issues.ts";
import type { AutomationDefinition, AutomationID } from "../domain/automation/contracts.ts";
import { scheduledIssueID, scheduleKind, type ScheduleKind } from "../domain/automation/scheduleKinds.ts";
import { listRecurringScheduleIssueIDs } from "../runner/scheduledRecurringIssue.ts";
import type { Row } from "../db/repositories/automationsModel.ts";

export type ScheduleRunView = {
  attempt_count: number;
  completed_at: string | null;
  detail: string;
  max_attempts: number;
  next_attempt_at: string;
  run_id: string;
  scheduled_for: string;
  status: string;
};

export type ScheduleIssueRef = { id: number; status: string; title: string };

/** 页面与 PI 共用的定时任务视图：只暴露「什么时候、对哪个 Issue/项目、最近结果」，不暴露 Workflow 内部字段。 */
export type ScheduleView = {
  created_at: string;
  expression: string;
  goal: string;
  id: AutomationID;
  issue: ScheduleIssueRef | null;
  issue_id: number;
  kind: ScheduleKind;
  latest_run: ScheduleRunView | null;
  name: string;
  next_run_at: string | null;
  project_id: string;
  recent_issue_ids: number[];
  recent_issues: ScheduleIssueRef[];
  reminder: { summary: string; title: string } | null;
  revision: number;
  runs?: ScheduleRunView[];
  status: AutomationDefinition["status"];
  timezone: string;
  title: string;
  updated_at: string;
};

export function scheduleView(db: RunnerDatabase, automation: AutomationDefinition, withRuns = false): ScheduleView | null {
  const trigger = getAutomationTrigger(db, automation.id);
  if (!trigger) return null;
  const kind = scheduleKind(automation, trigger);
  // continuous（Standing Order / 完成提醒）不是定时任务，不在这里出现。
  if (kind === "legacy" && trigger.type !== "cron" && trigger.type !== "manual") return null;
  const issueID = scheduledIssueID(trigger);
  const cron = trigger.type === "cron" ? trigger.config : null;
  const recentIDs = kind === "recurring_issue" ? listRecurringScheduleIssueIDs(db, automation.id, 10) : [];
  const runs = listRuns(db, automation.id, withRuns ? 30 : 1);
  return {
    created_at: automation.created_at,
    expression: cron?.expression ?? "",
    goal: cron?.task_goal ?? "",
    id: automation.id,
    issue: issueRef(db, issueID),
    issue_id: issueID,
    kind,
    latest_run: runs[0] ?? null,
    name: automation.name,
    next_run_at: automation.next_run_at,
    project_id: automation.owner.kind === "project" ? automation.owner.project_id : "",
    recent_issue_ids: recentIDs,
    recent_issues: recentIDs.map(id => issueRef(db, id)).filter((item): item is ScheduleIssueRef => item !== null),
    reminder: kind === "reminder" ? reminderRef(db, automation.id) : null,
    revision: automation.revision,
    ...(withRuns ? { runs } : {}),
    status: automation.status,
    timezone: cron?.timezone ?? "",
    title: cron?.task_title ?? "",
    updated_at: automation.updated_at
  };
}

function listRuns(db: RunnerDatabase, automationID: string, limit: number): ScheduleRunView[] {
  return db.sqlite.query<Row, [string, number]>(`select * from automation_runs where automation_id=?
    order by created_at desc, run_id desc limit ?`).all(automationID, limit).map(row => {
    const run = mapClaimedRun(row);
    return {
      attempt_count: run.attempt_count,
      completed_at: run.completed_at,
      detail: typeof run.summary.detail === "string" ? run.summary.detail : "",
      max_attempts: run.max_attempts,
      next_attempt_at: run.status === "queued" ? run.next_attempt_at : "",
      run_id: run.run_id,
      scheduled_for: run.scheduled_for,
      status: run.status
    };
  });
}

function issueRef(db: RunnerDatabase, id: number): ScheduleIssueRef | null {
  if (!id) return null;
  const issue = getIssue(db, id);
  return issue ? { id: issue.id, status: issue.status, title: issue.title } : { id, status: "deleted", title: "" };
}

function reminderRef(db: RunnerDatabase, automationID: string) {
  const row = db.sqlite.query<{ summary: string; title: string }, [string]>(
    "select title, summary from pi_reminders where automation_id=? limit 1"
  ).get(automationID);
  return row ? { summary: row.summary, title: row.title } : null;
}
