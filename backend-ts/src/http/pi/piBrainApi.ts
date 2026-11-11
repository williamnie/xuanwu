/**
 * R6.3：读玄武账本的只读接口，给冒烟脚本和排查用。
 *
 * | GET /api/pi/brain/events?hours=24&origin=weapon&limit=30 | 账本里的行，新的在前（只读） |
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { listBrainEvents } from "../../pi/brain/brainLedger.ts";
import { positiveInteger } from "../../util/values.ts";
import { json } from "../errors.ts";
import type { Router } from "../router.ts";

const MAX_HOURS = 24 * 30;

export function registerPiBrainRoutes(router: Router, context: { database: RunnerDatabase }): void {
  router.get("/api/pi/brain/events", (request) => {
    const params = new URL(request.url).searchParams;
    const hours = Math.min(positiveInteger(params.get("hours")) || 24, MAX_HOURS);
    const events = listBrainEvents(context.database, {
      sinceTime: new Date(Date.now() - hours * 3600_000),
      origin: params.get("origin")?.trim() || undefined,
      limit: positiveInteger(params.get("limit")) || 30
    });
    return json({ events });
  });
}
