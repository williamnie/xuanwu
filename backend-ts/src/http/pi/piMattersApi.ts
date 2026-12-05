/**
 * v0.4.0 M1 T1：Matter 只读接口。
 *
 * | GET | /api/pi/matters      | 事项列表（未结的在前；`?all=1` 含已结，`?limit=`，`?project=`） |
 * | GET | /api/pi/matters/:id  | 一件事的全貌：意图、挂靠实体、最近事件（被合并的 id 会落到最终那件） |
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { listMatters, MatterError, readMatterView } from "../../pi/matters/matterStore.ts";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";

export type PiMattersRouteContext = { database: RunnerDatabase };

export function registerPiMattersRoutes(router: Router, context: PiMattersRouteContext): void {
  router.get("/api/pi/matters", (request) => {
    const params = new URL(request.url).searchParams;
    const project = params.get("project");
    return json({
      matters: listMatters(context.database, {
        open: params.get("all") !== "1",
        limit: Number(params.get("limit") ?? 50) || 50,
        ...(project !== null ? { projectId: project } : {})
      })
    });
  });
  router.get("/api/pi/matters/:id", (request) => {
    const parts = new URL(request.url).pathname.split("/").filter(Boolean);
    const id = Number(parts[parts.indexOf("matters") + 1]);
    if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "invalid matter id");
    try {
      const matter = readMatterView(context.database, id);
      if (!matter) throw new HttpError(404, "matter not found");
      return json({ matter });
    } catch (error) {
      if (error instanceof MatterError) throw new HttpError(404, "matter not found");
      throw error;
    }
  });
}
