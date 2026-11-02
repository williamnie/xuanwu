/**
 * TD-6 第 7 节：联系我、用户作息与简报接口。
 *
 * | GET/PUT | /api/pi/contact/settings | 联系我渠道（形态 A）、每日上限、紧急次数、是否发待决汇总 |
 * | POST    | /api/pi/contact/test     | 经联系我渠道发一条测试消息（不受值守约束） |
 * | GET/PUT | /api/pi/schedule         | 用户作息 |
 * | GET     | /api/pi/briefs           | 简报列表（最近在前，`?limit=`） |
 * | POST    | /api/pi/briefs           | 手动生成并发送一份简报（kind = manual） |
 *
 * 写操作只接受用户（托管执行者 403），并记审计。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { createBrief, listBriefs, type BriefWriter } from "../../pi/briefs/briefs.ts";
import { sendContactMessage } from "../../pi/contact/contactDelivery.ts";
import { ContactSettingsError, readContactSettings, writeContactSettings } from "../../pi/contact/contactSettings.ts";
import { isOnDuty, nextWorkStart, readUserSchedule, UserScheduleError, writeUserSchedule } from "../../pi/contact/userSchedule.ts";
import { cleanString } from "../../util/values.ts";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";
import { requireAutonomyUser } from "./piAutonomyApi.ts";

export type PiContactRouteContext = { database: RunnerDatabase; briefWriter?: BriefWriter };

export function registerPiContactRoutes(router: Router, context: PiContactRouteContext): void {
  router.get("/api/pi/contact/settings", () => json({ settings: readContactSettings(context.database) }));
  router.put("/api/pi/contact/settings", (request) => putContactSettings(context.database, request));
  router.post("/api/pi/contact/test", (request) => postContactTest(context.database, request));
  router.get("/api/pi/schedule", () => json(scheduleView(context.database)));
  router.put("/api/pi/schedule", (request) => putSchedule(context.database, request));
  router.get("/api/pi/briefs", (request) => json({ briefs: listBriefs(context.database, Number(new URL(request.url).searchParams.get("limit") ?? 20)) }));
  router.post("/api/pi/briefs", (request) => postBrief(context, request));
}

async function putContactSettings(db: RunnerDatabase, request: Request): Promise<Response> {
  const actor = requireAutonomyUser(request);
  const body = await objectBody(request);
  let change;
  try {
    change = writeContactSettings(db, body);
  } catch (error) {
    if (error instanceof ContactSettingsError) throw new HttpError(400, error.message);
    throw error;
  }
  audit(db, actor, "contact_settings", "contact.settings_updated", request, { before: change.before, after: change.after });
  return json({ settings: change.after });
}

async function postContactTest(db: RunnerDatabase, request: Request): Promise<Response> {
  const actor = requireAutonomyUser(request);
  const body = await objectBody(request);
  const text = cleanString(body.text) || "这是一条联系我测试消息。收到就说明设置好了。";
  const result = sendContactMessage(db, {
    kind: "contact_test", text, idempotencyKey: `contact_test:${crypto.randomUUID()}`, summary: "联系我测试消息", bypassHold: true
  });
  if (result.status === "not_configured") throw new HttpError(409, "联系我渠道还没有设置");
  audit(db, actor, "contact_settings", "contact.test_sent", request, { status: result.status, intent_id: result.intent?.id ?? "" });
  return json({ status: result.status, outbox_id: result.outboxID });
}

function scheduleView(db: RunnerDatabase, now = new Date()) {
  const schedule = readUserSchedule(db);
  const onDuty = isOnDuty(schedule, now);
  return { schedule, on_duty: onDuty, next_work_start: onDuty ? "" : nextWorkStart(schedule, now) };
}

async function putSchedule(db: RunnerDatabase, request: Request): Promise<Response> {
  const actor = requireAutonomyUser(request);
  const body = await objectBody(request);
  let change;
  try {
    change = writeUserSchedule(db, body);
  } catch (error) {
    if (error instanceof UserScheduleError) throw new HttpError(400, error.message);
    throw error;
  }
  audit(db, actor, "user_schedule", "schedule.updated", request, { before: change.before, after: change.after });
  return json(scheduleView(db));
}

async function postBrief(context: PiContactRouteContext, request: Request): Promise<Response> {
  const actor = requireAutonomyUser(request);
  const body = await objectBody(request);
  const brief = await createBrief(context.database, { kind: "manual", write: context.briefWriter, deliver: body.deliver !== false });
  audit(context.database, actor, "briefs", "brief.manual_created", request, { brief_id: brief.id, generated_by: brief.generated_by, delivery_status: brief.delivery_status });
  return json({ brief }, { status: 201 });
}

async function objectBody(request: Request): Promise<Record<string, unknown>> {
  const raw = await request.text();
  if (raw.trim() === "") return {};
  let body: unknown;
  try { body = JSON.parse(raw); } catch { throw new HttpError(400, "request body must be valid JSON"); }
  if (body === null) return {};
  if (typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "request body must be a JSON object");
  return body as Record<string, unknown>;
}

function audit(db: RunnerDatabase, actor: string, actionID: string, eventType: string, request: Request, payload: Record<string, unknown>): void {
  createPiActionEvent(db, {
    action_id: actionID, actor, event_type: eventType, decision: "update",
    reason: cleanString(request.headers.get("x-change-reason")).slice(0, 200) || eventType,
    payload_json: JSON.stringify({ schema_version: "xw.contact.v1", ...payload })
  });
}
