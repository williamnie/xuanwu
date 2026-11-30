import type { RunnerDatabase } from "../../db/database.ts";
import { getIssue, type Issue } from "../../db/repositories/issues.ts";
import { ProjectNotFoundError } from "../../db/repositories/projects.ts";
import {
  createRecurringSchedule,
  getScheduleDetail,
  listSchedules,
  PI_SCHEDULE_ACTOR,
  ScheduleInputError,
  scheduleIssueOnce,
  setScheduleStatus
} from "../../schedule/scheduleService.ts";
import { createReminderFromAction } from "../actions/nonIssueProposalActions.ts";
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

/**
 * 统一的建定时入口：只回答「什么时候」（at 一次性 / cron 周期，二选一）和「做什么」（what）。
 * - remind：到点只通知用户本人，不建 Issue。at 或 cron 都可以。
 * - run_issue：到点把一个已有 Issue 按正常流程入队。只支持 at。
 * - new_issue：每个 cron 周期按 title + goal 新建 Issue 并入队。只支持 cron。
 * 内部仍落到 reminder.create / issue.schedule_enqueue / schedule.recurring_create 三种动作，审计与审批链不变。
 */
export type ScheduleCreateInput = {
  at?: string;
  cron?: string;
  goal?: string;
  issue_id?: number;
  name?: string;
  note?: string;
  project_id?: string;
  rationale?: string;
  timezone?: string;
  title?: string;
  what: string;
};

export type ScheduleListInput = { include_archived?: boolean; issue_id?: number; kind?: string; project_id?: string };
export type ScheduleCancelInput = { reason?: string; schedule_id: string };

type IssueScheduleContext = PiActionContext & { project?: { id: string } | null };

export function createScheduleAction(db: RunnerDatabase, context: IssueScheduleContext, input: ScheduleCreateInput): unknown {
  const what = cleanString(input.what);
  const at = cleanString(input.at);
  const cron = cleanString(input.cron);
  if ((at === "") === (cron === "")) throw new ScheduleInputError("schedule_create 需要 at（一次性）或 cron（周期）其中之一");
  if (what === "remind") return createReminderScheduleAction(db, context, input, at, cron);
  if (what === "run_issue") {
    if (cron) throw new ScheduleInputError("run_issue 只支持一次性的 at；要周期执行请用 what=new_issue 加 cron");
    if (!input.issue_id) throw new ScheduleInputError("run_issue 需要 issue_id");
    return createIssueScheduleEnqueueAction(db, context, {
      issue_id: input.issue_id, name: input.name, next_run_at: at, rationale: input.rationale, timezone: input.timezone
    });
  }
  if (what === "new_issue") {
    if (at) throw new ScheduleInputError("new_issue 只支持周期 cron；一次性的先建 Issue，再用 what=run_issue 加 at");
    return createRecurringScheduleAction(db, context, {
      cron, goal: cleanString(input.goal), name: input.name, project_id: input.project_id,
      rationale: input.rationale, timezone: input.timezone, title: cleanString(input.title)
    });
  }
  throw new ScheduleInputError(`未知的 what：${what}（可选 remind / run_issue / new_issue）`);
}

/** 提醒只通知用户本人：项目可选，没有项目时归属本机控制面。 */
function createReminderScheduleAction(
  db: RunnerDatabase, context: IssueScheduleContext, input: ScheduleCreateInput, at: string, cron: string
): unknown {
  const title = cleanString(input.title);
  if (!title) throw new ScheduleInputError("提醒需要 title（到点要提醒的内容）");
  const projectID = cleanString(input.project_id) || cleanString(context.project?.id);
  const payload = cleanObject({
    cron: cron || undefined,
    due_at: at || undefined,
    name: input.name,
    project_id: projectID,
    source: "runner_chat",
    summary: input.note,
    timezone: input.timezone,
    title
  });
  return createPendingPiAction(db, context, {
    actionType: "reminder.create",
    payload,
    projectID,
    rationale: input.rationale
  }, (action) => createReminderFromAction(db, action, payload));
}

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
