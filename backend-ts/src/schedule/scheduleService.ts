import type { RunnerDatabase } from "../db/database.ts";
import {
  createAutomation,
  getAutomation,
  getAutomationTrigger,
  listAutomations,
  reviseAutomationTrigger,
  transitionAutomationStatus,
  updateAutomationDefinition
} from "../db/repositories/automations.ts";
import { enqueueAutomationRunNow, nextCronOccurrence } from "../db/repositories/automationScheduler.ts";
import { getIssue } from "../db/repositories/issues.ts";
import { getProject } from "../db/repositories/projects.ts";
import {
  CRON_TASK_GOAL_MAX_LENGTH,
  issueScheduleEnqueueNamespace,
  type AutomationDefinition,
  type AutomationID,
  type AutomationRun
} from "../domain/automation/contracts.ts";
import {
  ISSUE_ENQUEUE_WORKFLOW_REF,
  RECURRING_ISSUE_WORKFLOW_REF,
  scheduledIssueID,
  scheduleKind
} from "../domain/automation/scheduleKinds.ts";
import { assertAutomaticWork } from "../domain/work/manualWork.ts";
import { cleanString } from "../util/values.ts";
import {
  audit,
  parseScheduleTime,
  positive,
  ScheduleInputError,
  scheduleTimeZone,
  type ScheduleActor
} from "./scheduleInputs.ts";
import { scheduleView, type ScheduleView } from "./scheduleViews.ts";

export { parseScheduleTime, PI_SCHEDULE_ACTOR, ScheduleInputError, USER_SCHEDULE_ACTOR, type ScheduleActor } from "./scheduleInputs.ts";

/** 周期任务模板标题上限：Issue 标题 50 字，留出「 · MM-DD HH:mm」后缀。 */
export const RECURRING_TITLE_MAX_RUNES = 36;
/** 两次触发至少间隔这么久，防止误配成每分钟建一个 Issue。 */
const MIN_RECURRING_INTERVAL_MS = 10 * 60_000;
const ONCE_STATUSES = new Set(["triage", "todo"]);


export type IssueOnceInput = { issue_id: number; name?: string; run_at: string; timezone?: string };
export type RecurringInput = {
  expression: string;
  goal: string;
  name?: string;
  project_id: string;
  timezone?: string;
  title: string;
};
export type SchedulePatch = Partial<Omit<RecurringInput, "project_id">> & { run_at?: string };
export type ScheduleListFilter = { include_archived?: boolean; issue_id?: number; kind?: string; project_id?: string };

export function scheduleIssueOnce(db: RunnerDatabase, input: IssueOnceInput, actor: ScheduleActor, now = new Date()) {
  const issue = getIssue(db, positive(input.issue_id, "issue_id"));
  if (!issue) throw new ScheduleInputError(`Issue #${input.issue_id} 不存在`);
  if (!ONCE_STATUSES.has(issue.status)) {
    throw new ScheduleInputError(`Issue #${issue.id} 当前是 ${issue.status}，只有待分拣或待执行的 Issue 才能定时执行`);
  }
  try { assertAutomaticWork(issue); } catch (error) { throw new ScheduleInputError((error as Error).message); }
  const timezone = scheduleTimeZone(db, input.timezone);
  const runAt = parseScheduleTime(input.run_at, timezone);
  const id = `automation:issue-${issue.id}-${crypto.randomUUID()}` as const;
  const created = db.transaction(() => {
    // 同一个 Issue 只保留一个待执行的定时：改时间即替换，避免重复创建后跑两次。
    const replaced = pendingOnceSchedules(db, issue.id).map(item => {
      transitionAutomationStatus(db, item.id, {
        audit: audit(actor, item.id, "replace", now, `replaced by a newer schedule for Issue #${issue.id}`),
        expected_revision: item.revision,
        status: "archived"
      });
      return item.id;
    });
    const automation = createAutomation(db, {
      id,
      idempotency_namespace: issueScheduleEnqueueNamespace(issue.id, id),
      mode: "execute_allowed",
      name: cleanString(input.name) || `定时执行 #${issue.id} ${issue.title}`.slice(0, 120),
      next_run_at: runAt,
      owner: { kind: "project", project_id: issue.project_id },
      permission_policy_ref: `project-policy:${issue.project_id}`,
      status: "active",
      trigger: { type: "manual", config: { target_issue_id: issue.id } },
      trigger_created_by: actor.id,
      workflow_ref: ISSUE_ENQUEUE_WORKFLOW_REF
    }, now.toISOString(), audit(actor, id, "create", now, `schedule Issue #${issue.id} at ${runAt}`));
    return { automation, replaced };
  })();
  return { replaced_schedule_ids: created.replaced, schedule: requireView(db, created.automation.id) };
}

export function createRecurringSchedule(db: RunnerDatabase, input: RecurringInput, actor: ScheduleActor, now = new Date()) {
  const projectID = cleanString(input.project_id);
  if (!projectID || !getProject(db, projectID)) throw new ScheduleInputError("周期任务必须选择一个存在的项目");
  const template = recurringTemplate(db, input, now);
  const id = `automation:recurring-${crypto.randomUUID()}` as const;
  createAutomation(db, {
    id,
    idempotency_namespace: `schedule.recurring:${id}`,
    mode: "execute_allowed",
    name: cleanString(input.name) || template.title,
    next_run_at: template.next_run_at,
    owner: { kind: "project", project_id: projectID },
    permission_policy_ref: `project-policy:${projectID}`,
    status: "active",
    trigger: { type: "cron", config: template.config },
    trigger_created_by: actor.id,
    workflow_ref: RECURRING_ISSUE_WORKFLOW_REF
  }, now.toISOString(), audit(actor, id, "create", now, `create recurring schedule ${template.config.expression}`));
  return requireView(db, id);
}

export function updateSchedule(db: RunnerDatabase, rawID: string, patch: SchedulePatch, actor: ScheduleActor, now = new Date()) {
  const { automation, kind, trigger } = requireSchedule(db, rawID);
  if (automation.status === "archived") throw new ScheduleInputError("已结束的定时任务不能修改");
  const name = patch.name === undefined ? undefined : cleanString(patch.name);
  if (kind === "issue_once") {
    const timezone = scheduleTimeZone(db, patch.timezone);
    const runAt = patch.run_at === undefined ? undefined : parseScheduleTime(patch.run_at, timezone);
    if (runAt === undefined && !name) throw new ScheduleInputError("没有可修改的字段");
    updateAutomationDefinition(db, automation.id, {
      ...(name ? { name } : {}),
      ...(runAt ? { next_run_at: runAt } : {})
    }, automation.revision, audit(actor, automation.id, "update", now, "update one-time schedule"));
    return requireView(db, automation.id);
  }
  if (kind !== "recurring_issue" || trigger?.type !== "cron") throw new ScheduleInputError("这类定时任务不支持在这里修改");
  const current = trigger.config;
  const template = recurringTemplate(db, {
    expression: patch.expression ?? current.expression,
    goal: patch.goal ?? current.task_goal ?? "",
    project_id: automation.owner.kind === "project" ? automation.owner.project_id : "",
    timezone: patch.timezone ?? current.timezone,
    title: patch.title ?? current.task_title ?? automation.name
  }, now);
  db.transaction(() => {
    let revision = automation.revision;
    if (name && name !== automation.name) {
      revision = updateAutomationDefinition(db, automation.id, { name }, revision,
        audit(actor, automation.id, "rename", now, "rename recurring schedule")).revision;
    }
    if (!sameConfig(template.config, current)) {
      const nextRunAt = automation.status === "active" ? template.next_run_at : automation.next_run_at;
      reviseAutomationTrigger(db, automation.id, { type: "cron", config: template.config },
        audit(actor, automation.id, "trigger", now, "revise recurring schedule"), nextRunAt, revision);
    }
  })();
  return requireView(db, automation.id);
}

export function setScheduleStatus(
  db: RunnerDatabase,
  rawID: string,
  status: "active" | "paused" | "archived",
  actor: ScheduleActor,
  now = new Date()
) {
  const { automation, trigger } = requireSchedule(db, rawID);
  if (automation.status === status) return requireView(db, automation.id);
  db.transaction(() => {
    const next = transitionAutomationStatus(db, automation.id, {
      audit: audit(actor, automation.id, `status:${status}`, now, `schedule ${status}`),
      expected_revision: automation.revision,
      status
    });
    // 周期任务恢复时从现在往后排，暂停期间错过的周期不补。
    if (status === "active" && trigger?.type === "cron") {
      const nextRunAt = nextCronOccurrence(trigger.config.expression, trigger.config.timezone, now)?.toISOString() ?? null;
      updateAutomationDefinition(db, automation.id, { next_run_at: nextRunAt }, next.revision,
        audit(actor, automation.id, "resume", now, "recompute next run on resume"));
    }
  })();
  return requireView(db, automation.id);
}

export function runScheduleNow(db: RunnerDatabase, rawID: string, actor: ScheduleActor, now = new Date()): AutomationRun {
  const { automation } = requireSchedule(db, rawID);
  if (automation.status !== "active") throw new ScheduleInputError("只有生效中的定时任务可以立即执行");
  return enqueueAutomationRunNow(db, automation.id, automation.revision,
    audit(actor, automation.id, "run-now", now, "run schedule now"), now);
}

export function listSchedules(db: RunnerDatabase, filter: ScheduleListFilter = {}): ScheduleView[] {
  const projectID = cleanString(filter.project_id);
  const issueID = Number(filter.issue_id) || 0;
  return listAutomations(db, projectID ? { project_id: projectID } : {})
    .filter(item => filter.include_archived || item.status !== "archived")
    .map(item => scheduleView(db, item))
    .filter((view): view is ScheduleView => view !== null)
    .filter(view => !filter.kind || view.kind === filter.kind)
    .filter(view => !issueID || view.issue_id === issueID || view.recent_issue_ids.includes(issueID));
}

export function getScheduleDetail(db: RunnerDatabase, rawID: string) {
  const { automation } = requireSchedule(db, rawID);
  return requireView(db, automation.id, true);
}

function recurringTemplate(db: RunnerDatabase, input: Omit<RecurringInput, "name">, now: Date) {
  const title = cleanString(input.title);
  const goal = cleanString(input.goal);
  const expression = cleanString(input.expression).replace(/\s+/g, " ");
  const timezone = scheduleTimeZone(db, input.timezone);
  if (!title || [...title].length > RECURRING_TITLE_MAX_RUNES) {
    throw new ScheduleInputError(`标题不能为空，且不超过 ${RECURRING_TITLE_MAX_RUNES} 字`);
  }
  if (!goal || goal.length > CRON_TASK_GOAL_MAX_LENGTH) throw new ScheduleInputError("每次要做什么（目标）不能为空");
  try { assertAutomaticWork({ title, description: goal }); } catch (error) { throw new ScheduleInputError((error as Error).message); }
  let first: Date | null;
  let second: Date | null;
  try {
    first = nextCronOccurrence(expression, timezone, now);
    second = first && nextCronOccurrence(expression, timezone, first);
  } catch (error) {
    throw new ScheduleInputError(`cron 表达式无效：${(error as Error).message}`);
  }
  if (!first) throw new ScheduleInputError("这个 cron 表达式一年内不会触发");
  if (second && second.getTime() - first.getTime() < MIN_RECURRING_INTERVAL_MS) {
    throw new ScheduleInputError("周期太短：两次执行至少间隔 10 分钟");
  }
  return { config: { expression, task_goal: goal, task_title: title, timezone }, next_run_at: first.toISOString(), title };
}

function sameConfig(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every(key => (left[key] ?? "") === (right[key] ?? ""));
}

function pendingOnceSchedules(db: RunnerDatabase, issueID: number): AutomationDefinition[] {
  return listAutomations(db).filter(item => {
    if (item.status === "archived") return false;
    const trigger = getAutomationTrigger(db, item.id);
    return scheduleKind(item, trigger) === "issue_once" && scheduledIssueID(trigger) === issueID;
  });
}

function requireSchedule(db: RunnerDatabase, rawID: string) {
  const text = cleanString(rawID);
  const id = (text.startsWith("automation:") ? text : `automation:${text}`) as AutomationID;
  const automation = getAutomation(db, id);
  const trigger = automation ? getAutomationTrigger(db, id) : null;
  if (!automation) throw new ScheduleNotFoundError(`定时任务 ${text} 不存在`);
  return { automation, kind: scheduleKind(automation, trigger), trigger };
}

export class ScheduleNotFoundError extends Error {}

function requireView(db: RunnerDatabase, id: AutomationID, withRuns = false): ScheduleView {
  const automation = getAutomation(db, id);
  const view = automation && scheduleView(db, automation, withRuns);
  if (!view) throw new ScheduleNotFoundError(`定时任务 ${id} 不存在`);
  return view;
}


