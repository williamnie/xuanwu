import type { RunnerDatabase } from "../../db/database.ts";
import { getIssue, type Issue } from "../../db/repositories/issues.ts";
import { ProjectNotFoundError } from "../../db/repositories/projects.ts";
import {
  createRecurringSchedule,
  getScheduleDetail,
  listSchedules,
  PI_SCHEDULE_ACTOR,
  scheduleIssueOnce,
  setScheduleStatus
} from "../../schedule/scheduleService.ts";
import type { ScheduleView } from "../../schedule/scheduleViews.ts";
import { createPendingPiAction, executeSafePiAction, type PiActionContext } from "../actions/actionEngine.ts";
import { scopedRunnerChatActionContext } from "./runnerChatAuthorization.ts";
import { cleanString } from "../../util/values.ts";

export type IssueScheduleEnqueueInput = {
  issue_id: number;
  name?: string;
  next_run_at: string;
  rationale?: string;
  timezone?: string;
};

export type RecurringScheduleCreateInput = {
  cron: string;
  goal: string;
  name?: string;
  project_id?: string;
  rationale?: string;
  timezone?: string;
  title: string;
};

export type ScheduleListInput = { include_archived?: boolean; issue_id?: number; kind?: string; project_id?: string };
export type ScheduleCancelInput = { reason?: string; schedule_id: string };

type IssueScheduleContext = PiActionContext & { project?: { id: string } | null };

export function createIssueScheduleEnqueueAction(
  db: RunnerDatabase,
  context: IssueScheduleContext,
  input: IssueScheduleEnqueueInput
): unknown {
  const issue = mustGetIssue(db, input.issue_id);
  const payload = cleanObject({
    issue_id: issue.id,
    name: input.name,
    next_run_at: input.next_run_at,
    timezone: input.timezone
  });
  const actionContext = scopedRunnerChatActionContext(context, "issue.schedule_enqueue", {
    issueID: issue.id,
    projectID: issue.project_id
  });
  return createPendingPiAction(db, actionContext, {
    actionType: "issue.schedule_enqueue",
    issueID: issue.id,
    payload,
    projectID: issue.project_id,
    rationale: input.rationale
  }, () => createIssueEnqueueCron(db, payload));
}

/** 已批准的 issue.schedule_enqueue：同一 Issue 只保留一个待执行定时，重排即替换。 */
export function createIssueEnqueueCron(db: RunnerDatabase, payload: Record<string, unknown>) {
  const result = scheduleIssueOnce(db, {
    issue_id: Number(payload.issue_id),
    name: cleanString(payload.name),
    run_at: cleanString(payload.next_run_at),
    timezone: cleanString(payload.timezone)
  }, PI_SCHEDULE_ACTOR);
  return {
    automation_id: result.schedule.id,
    issue_id: result.schedule.issue_id,
    next_run_at: result.schedule.next_run_at || "",
    replaced_schedule_ids: result.replaced_schedule_ids,
    schedule_id: result.schedule.id,
    status: result.schedule.status,
    type: "issue.schedule_enqueue" as const
  };
}

export function createRecurringScheduleAction(
  db: RunnerDatabase,
  context: IssueScheduleContext,
  input: RecurringScheduleCreateInput
): unknown {
  const projectID = cleanString(input.project_id) || cleanString(context.project?.id);
  if (!projectID) throw new Error("project_id is required for a recurring schedule");
  const payload = cleanObject({
    cron: input.cron,
    goal: input.goal,
    name: input.name,
    project_id: projectID,
    timezone: input.timezone,
    title: input.title
  });
  const actionContext = scopedRunnerChatActionContext(context, "schedule.recurring_create", { projectID });
  return createPendingPiAction(db, actionContext, {
    actionType: "schedule.recurring_create",
    payload,
    projectID,
    rationale: input.rationale
  }, () => createRecurringScheduleFromPayload(db, payload));
}

export function createRecurringScheduleFromPayload(db: RunnerDatabase, payload: Record<string, unknown>) {
  const schedule = createRecurringSchedule(db, {
    expression: cleanString(payload.cron),
    goal: cleanString(payload.goal),
    name: cleanString(payload.name),
    project_id: cleanString(payload.project_id),
    timezone: cleanString(payload.timezone),
    title: cleanString(payload.title)
  }, PI_SCHEDULE_ACTOR);
  return { schedule: compactSchedule(schedule), type: "schedule.recurring_create" as const };
}

export function cancelScheduleAction(db: RunnerDatabase, context: IssueScheduleContext, input: ScheduleCancelInput): unknown {
  const schedule = getScheduleDetail(db, input.schedule_id);
  const payload = cleanObject({ reason: input.reason, schedule_id: schedule.id });
  const actionContext = scopedRunnerChatActionContext(context, "schedule.cancel", {
    issueID: schedule.issue_id || undefined,
    projectID: schedule.project_id
  });
  return createPendingPiAction(db, actionContext, {
    actionType: "schedule.cancel",
    ...(schedule.issue_id ? { issueID: schedule.issue_id } : {}),
    payload,
    projectID: schedule.project_id,
    rationale: input.reason
  }, () => cancelScheduleFromPayload(db, payload));
}

export function cancelScheduleFromPayload(db: RunnerDatabase, payload: Record<string, unknown>) {
  const schedule = setScheduleStatus(db, cleanString(payload.schedule_id), "archived", PI_SCHEDULE_ACTOR);
  return { schedule: compactSchedule(schedule), type: "schedule.cancel" as const };
}

export function listSchedulesAction(db: RunnerDatabase, context: IssueScheduleContext, input: ScheduleListInput) {
  const projectID = cleanString(input.project_id);
  return executeSafePiAction(db, context, {
    actionType: "schedule.list",
    payload: cleanObject({ ...input }),
    projectID: projectID || cleanString(context.project?.id),
    execute: () => ({
      schedules: listSchedules(db, {
        include_archived: input.include_archived === true,
        issue_id: input.issue_id,
        kind: cleanString(input.kind),
        project_id: projectID
      }).map(compactSchedule)
    })
  });
}

/** 给 PI 看的精简视图：时间、对象、最近一次结果与重试时间。 */
function compactSchedule(view: ScheduleView) {
  const run = view.latest_run;
  return cleanObject({
    schedule_id: view.id,
    kind: view.kind,
    name: view.name,
    status: view.status,
    project_id: view.project_id,
    issue: view.issue ?? undefined,
    cron: view.expression || undefined,
    timezone: view.timezone || undefined,
    title: view.title || undefined,
    next_run_at: view.next_run_at ?? undefined,
    recent_issues: view.recent_issues.length ? view.recent_issues.slice(0, 3) : undefined,
    latest_run: run ? cleanObject({
      status: run.status,
      detail: run.detail,
      scheduled_for: run.scheduled_for,
      attempts: `${run.attempt_count}/${run.max_attempts}`,
      next_retry_at: run.next_attempt_at || undefined
    }) : undefined
  });
}

function mustGetIssue(db: RunnerDatabase, id: number): Issue {
  const issue = getIssue(db, id);
  if (!issue) throw new ProjectNotFoundError();
  return issue;
}

function cleanObject(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined && value !== ""));
}
