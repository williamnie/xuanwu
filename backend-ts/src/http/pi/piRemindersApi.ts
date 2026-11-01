/**
 * ADR-XW-0098 2.6：提醒触达设置。
 *
 * | GET /api/pi/reminders/settings | 返回 `{ notify_route }`（未配置为 null） |
 * | PUT /api/pi/reminders/settings | `notify_route: { channel, chat_id, thread_id? } | null` |
 *
 * `notify_route` 是用户本人接收提醒的 IM 会话（例如自己和玄武机器人的单聊）。未配置时提醒只进 Attention。
 * 写操作只接受用户（托管执行者 403），并记审计。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { readReminderNotifyRoute, writeReminderNotifyRoute } from "../../pi/reminders/reminderDelivery.ts";
import { cleanString } from "../../util/values.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { requireAutonomyUser } from "./piAutonomyApi.ts";

export function registerPiReminderRoutes(router: Router, context: { database: RunnerDatabase }): void {
  router.get("/api/pi/reminders/settings", () => json({ notify_route: readReminderNotifyRoute(context.database) }));
  router.put("/api/pi/reminders/settings", (request) => putSettings(context.database, request));
}

async function putSettings(db: RunnerDatabase, request: Request): Promise<Response> {
  const actor = requireAutonomyUser(request);
  const body = await parseJsonBody(request) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || !("notify_route" in body)) throw new HttpError(400, "notify_route is required (object or null)");
  const raw = body.notify_route;
  if (raw !== null && (typeof raw !== "object" || Array.isArray(raw))) throw new HttpError(400, "notify_route must be an object or null");
  const before = readReminderNotifyRoute(db);
  let after;
  try {
    after = writeReminderNotifyRoute(db, raw === null ? null : {
      channel: cleanString((raw as Record<string, unknown>).channel),
      chat_id: cleanString((raw as Record<string, unknown>).chat_id),
      thread_id: cleanString((raw as Record<string, unknown>).thread_id)
    });
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : "invalid notify_route");
  }
  createPiActionEvent(db, {
    action_id: "reminder_settings", actor, event_type: "reminder.settings_updated", decision: "update",
    reason: cleanString(request.headers.get("x-change-reason")).slice(0, 200) || "user updated reminder notify route",
    payload_json: JSON.stringify({ schema_version: "xw.reminder.v1", before, after })
  });
  return json({ notify_route: after });
}
