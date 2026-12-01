/**
 * R6.3：读玄武账本的只读接口，给冒烟脚本和排查用。
 *
 * | GET /api/pi/brain/events?hours=24&origin=weapon&limit=30 | 账本里的行，新的在前（只读） |
 * | GET/PUT /api/pi/brain/settings | R 系列开关：inbox_review（off / shadow / on）、world_digest（on / off）；PUT 只限用户本人 |
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { listBrainEvents } from "../../pi/brain/brainLedger.ts";
import { positiveInteger } from "../../util/values.ts";
import { HttpError, json } from "../errors.ts";
import { INBOX_REVIEW_PREFERENCE_KEY, WORLD_DIGEST_PREFERENCE_KEY, inboxReviewMode, worldDigestEnabled } from "../../pi/brain/brainSettings.ts";
import { requireAutonomyUser } from "./piAutonomyApi.ts";
import type { Router } from "../router.ts";
import { bt } from "../../i18n/text.ts";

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
  router.get("/api/pi/brain/settings", () => json(brainSettingsView(context.database)));
  router.put("/api/pi/brain/settings", async (request) => {
    requireAutonomyUser(request);
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, bt("b.http.pi.piBrainApi.1"));
    const unknown = Object.keys(body).filter(key => key !== "inbox_review" && key !== "world_digest");
    if (unknown.length) throw new HttpError(400, bt("b.http.pi.piBrainApi.2", { value: unknown.join(", ") }));
    if ("inbox_review" in body && !["off", "shadow", "on"].includes(String(body.inbox_review))) throw new HttpError(400, bt("b.http.pi.piBrainApi.3"));
    if ("world_digest" in body && !["on", "off"].includes(String(body.world_digest))) throw new HttpError(400, bt("b.http.pi.piBrainApi.4"));
    const now = new Date().toISOString();
    const write = (key: string, value: string) => context.database.sqlite.run(
      "insert into app_preferences (key, value, updated_at) values (?, ?, ?) on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at",
      [key, value, now]);
    if ("inbox_review" in body) write(INBOX_REVIEW_PREFERENCE_KEY, String(body.inbox_review));
    if ("world_digest" in body) write(WORLD_DIGEST_PREFERENCE_KEY, String(body.world_digest));
    return json(brainSettingsView(context.database));
  });
}

function brainSettingsView(db: RunnerDatabase) {
  return { inbox_review: inboxReviewMode(db), world_digest: worldDigestEnabled(db) ? "on" : "off" };
}
