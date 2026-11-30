import type { RunnerDatabase } from "../../db/database.ts";
import { applyStalePendingActions, dryRunStalePendingActions } from "../../pi/actions/stalePendingActions.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { cleanString } from "../../util/values.ts";
import { objectBody as parseObjectBody } from "./piReportsApi.ts";

type PiMaintenanceContext = {
  database: RunnerDatabase;
};

export function registerPiMaintenanceRoutes(router: Router, context: PiMaintenanceContext): void {
  router.get("/api/pi/maintenance/stale-pending-actions", () => json(dryRunStalePendingActions(context.database)));
  router.post("/api/pi/maintenance/stale-pending-actions/apply", async (request) => {
    const body = await parseObjectBody(request);
    if (body.confirm !== true) throw new HttpError(400, "confirm=true is required before applying stale cleanup");
    return json(applyStalePendingActions(context.database, { backupDir: cleanString(body.backup_dir) }));
  });
}
