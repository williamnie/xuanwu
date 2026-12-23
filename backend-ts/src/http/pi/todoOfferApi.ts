/**
 * 网页「待我处理」上的「要不要记成待办」卡。App 和桌宠走 /api/app/cards/:id/decision，两边共用 decideTodoOffer。
 *
 * | POST /api/pi/inbox/todo-offers/:id/respond | {accept} | 记下来 / 不用 |
 */
import { respondTodoOffer, TodoOfferError } from "../../pi/inbox/todoOffer.ts";
import type { AppContext } from "../app/appApi.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { requireAutonomyUser } from "./piAutonomyApi.ts";

export function decideTodoOffer(context: AppContext, id: number, accept: boolean, actor: string) {
  try {
    const result = respondTodoOffer(context.database, id, accept, actor, context.now?.());
    context.bus?.publish({ type: "app.feed_changed" });
    context.bus?.publish({ type: "attention.rule_updated" });
    return result;
  } catch (error) {
    if (error instanceof TodoOfferError) throw new HttpError(error.status, error.message);
    throw error;
  }
}

export function registerTodoOfferRoutes(router: Router, context: AppContext): void {
  router.post("/api/pi/inbox/todo-offers/:id/respond", async (request) => {
    const actor = requireAutonomyUser(request);
    const body = await parseJsonBody(request) as { accept?: unknown } | null;
    if (typeof body?.accept !== "boolean") throw new HttpError(400, "accept must be boolean");
    const id = Number(new URL(request.url).pathname.split("/").at(-2));
    if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "invalid id");
    return json(decideTodoOffer(context, id, body.accept, actor));
  });
}
