import type { RunnerDatabase } from "../../db/database.ts";
import type { EventBus } from "../../events/bus.ts";
import {
  createRecurringSchedule,
  getScheduleDetail,
  listSchedules,
  runScheduleNow,
  scheduleIssueOnce,
  ScheduleInputError,
  ScheduleNotFoundError,
  setScheduleStatus,
  updateSchedule,
  USER_SCHEDULE_ACTOR
} from "../../schedule/scheduleService.ts";
import type { ScheduleView } from "../../schedule/scheduleViews.ts";
import { cleanString, type JsonObject } from "../../util/values.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { bt } from "../../i18n/text.ts";

type ScheduleApiContext = { bus?: EventBus; database: RunnerDatabase };
/**
 * 定时任务 API（页面用）：只有「定时执行已有 Issue」与「周期新建 Issue」两种可创建的类型，
 * 提醒由 PI 创建、这里可查看/暂停/取消。底层仍是 native Automation 的触发与租约。
 */
export function registerScheduleRoutes(router: Router, context: ScheduleApiContext): void {
  router.get("/api/schedules", (request) => handle(() => {
    const params = new URL(request.url).searchParams;
    return { schedules: listSchedules(context.database, {
      include_archived: params.get("include_archived") === "1",
      issue_id: Number(params.get("issue_id")) || undefined,
      kind: cleanString(params.get("kind")),
      project_id: cleanString(params.get("project_id"))
    }) };
  }));
  router.get("/api/schedules/:id", (request) => handle(() => ({ schedule: getScheduleDetail(context.database, scheduleID(request)) })));
  router.post("/api/schedules/issue-once", async (request) => {
    const body = await objectBody(request);
    return handle(() => {
      const result = scheduleIssueOnce(context.database, {
        issue_id: Number(body.issue_id),
        name: text(body.name),
        run_at: text(body.run_at),
        timezone: text(body.timezone)
      }, USER_SCHEDULE_ACTOR);
      publish(context, "automation.created", result.schedule);
      return result;
    }, 201);
  });
  router.post("/api/schedules/recurring", async (request) => {
    const body = await objectBody(request);
    return handle(() => {
      const schedule = createRecurringSchedule(context.database, {
        expression: text(body.expression),
        goal: text(body.goal),
        name: text(body.name),
        project_id: text(body.project_id),
        timezone: text(body.timezone),
        title: text(body.title)
      }, USER_SCHEDULE_ACTOR);
      publish(context, "automation.created", schedule);
      return { schedule };
    }, 201);
  });
  router.patch("/api/schedules/:id", async (request) => {
    const body = await objectBody(request);
    return handle(() => {
      const patch = Object.fromEntries(["expression", "goal", "name", "run_at", "timezone", "title"]
        .filter(key => body[key] !== undefined).map(key => [key, text(body[key])]));
      const schedule = updateSchedule(context.database, scheduleID(request), patch, USER_SCHEDULE_ACTOR);
      publish(context, "automation.updated", schedule);
      return { schedule };
    });
  });
  router.post("/api/schedules/:id/status", async (request) => {
    const body = await objectBody(request);
    const status = text(body.status);
    if (status !== "active" && status !== "paused" && status !== "archived") throw new HttpError(400, bt("b.http.work.scheduleApi.1"));
    return handle(() => {
      const schedule = setScheduleStatus(context.database, scheduleID(request), status, USER_SCHEDULE_ACTOR);
      publish(context, "automation.status_changed", schedule);
      return { schedule };
    });
  });
  router.post("/api/schedules/:id/run-now", (request) => handle(() => {
    const run = runScheduleNow(context.database, scheduleID(request), USER_SCHEDULE_ACTOR);
    const schedule = getScheduleDetail(context.database, run.automation_id);
    publish(context, "automation.run_queued", schedule, run.run_id);
    return { run, schedule };
  }, 202));
}

function handle(write: () => unknown, status = 200): Response {
  try {
    return json(write(), { status });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof ScheduleNotFoundError) throw new HttpError(404, error.message);
    if (error instanceof ScheduleInputError) throw new HttpError(400, error.message);
    const message = error instanceof Error ? error.message : "定时任务操作失败";
    throw new HttpError(/conflict|already exists|only active/.test(message) ? 409 : 400, message);
  }
}

function publish(context: ScheduleApiContext, type: string, schedule: ScheduleView, runID = ""): void {
  context.bus?.publish({
    projectId: schedule.project_id,
    status: schedule.status,
    type,
    payload: JSON.stringify({ automation_id: schedule.id, revision: schedule.revision, run_id: runID })
  });
}

function scheduleID(request: Request): string {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  return decodeURIComponent(parts[parts.indexOf("schedules") + 1] || "");
}

async function objectBody(request: Request): Promise<JsonObject> {
  const value = await parseJsonBody(request);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, bt("b.http.work.scheduleApi.2"));
  return value as JsonObject;
}

function text(value: unknown): string { return typeof value === "number" ? String(value) : cleanString(value); }
