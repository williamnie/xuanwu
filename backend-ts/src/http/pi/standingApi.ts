/**
 * ADR-XW-0103 §7.4 强设定：
 * GET /api/pi/standing-instructions；PATCH /api/pi/standing-instructions/:id {mode}；DELETE 撤销。只接受用户。
 * runStandingAsks 由分拣落地后调用，只读设定，不写。
 */
import { changeStandingInstruction, listStandingInstructions, STANDING_MODES, type StandingMode } from "../../db/repositories/pi/standingInstructions.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { getAttentionInboxItem } from "../../db/repositories/intakeRuns.ts";
import { readInboxAutonomySettings } from "../../pi/actions/inboxAutonomySettings.ts";
import { ownWorkOn } from "../../pi/backstop/openMatters.ts";
import { runStandingAsk } from "../../pi/precedents/precedentAsk.ts";
import { readPrecedentAsk } from "../../pi/precedents/precedentAskItem.ts";
import { standingText } from "../../pi/precedents/standingTool.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import type { AppContext } from "../app/appApi.ts";
import { standingAskDeps, withAskLock } from "./precedentAskApi.ts";
import { requireAutonomyUser } from "./piAutonomyApi.ts";

export function registerStandingRoutes(router: Router, context: { database: RunnerDatabase }): void {
  const db = context.database;
  router.get("/api/pi/standing-instructions", () => json(listStandingInstructions(db).map((item) => ({ ...item, text: standingText(db, item) }))));
  router.patch("/api/pi/standing-instructions/:id", async (request) => {
    const actor = requireAutonomyUser(request);
    const body = await parseJsonBody(request) as { mode?: unknown } | null;
    if (!STANDING_MODES.includes(body?.mode as StandingMode)) throw new HttpError(400, "mode must be auto, ask or ignore");
    return json(changed(db, changeStandingInstruction(db, routeId(request), { mode: body!.mode as StandingMode }, actor)));
  });
  router.delete("/api/pi/standing-instructions/:id", (request) => json(changed(db, changeStandingInstruction(db, routeId(request), { revoke: true }, requireAutonomyUser(request)))));
}

export async function runStandingAsks(context: AppContext, ids: number[], now = new Date()): Promise<void> {
  const db = context.database;
  for (const id of ids) {
    await withAskLock(context, id, () => runStandingAsk(db, standingAskDeps(context), id, () => {
      if (!readInboxAutonomySettings(db).enabled) return "disabled";
      const item = getAttentionInboxItem(db, id)!, { ask } = readPrecedentAsk(db, id)!;
      return ownWorkOn(db, { ref: `attention:${id}`, title: item.title, chat_id: ask.inbox_chat_id, who: ask.sender_name, event_ids: ask.event_ids, created_at: item.created_at }, now) ? "own_work" : "";
    }, now));
  }
}

function changed(db: RunnerDatabase, item: ReturnType<typeof changeStandingInstruction>) {
  if (!item) throw new HttpError(404, "standing instruction not found");
  return { ...item, text: standingText(db, item) };
}

function routeId(request: Request): number {
  const id = Number(new URL(request.url).pathname.split("/").at(-1));
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "invalid id");
  return id;
}
