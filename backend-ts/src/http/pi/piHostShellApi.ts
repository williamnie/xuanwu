/**
 * host_shell「以后都允许」名单。
 *
 * | GET    | /api/pi/host-shell/allowed-programs           | 已允许的程序 |
 * | DELETE | /api/pi/host-shell/allowed-programs/:program  | 撤销（只有用户本人） |
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { listHostShellAllowedPrograms, revokeHostShellProgram } from "../../pi/tools/hostShellAllow.ts";
import { json } from "../errors.ts";
import type { Router } from "../router.ts";
import { requireAutonomyUser } from "./piAutonomyApi.ts";

export function registerPiHostShellRoutes(router: Router, context: { database: RunnerDatabase }): void {
  router.get("/api/pi/host-shell/allowed-programs", () => json({ programs: listHostShellAllowedPrograms(context.database) }));
  router.delete("/api/pi/host-shell/allowed-programs/:program", (request) => {
    requireAutonomyUser(request);
    const parts = new URL(request.url).pathname.split("/");
    const program = decodeURIComponent(parts[parts.length - 1] ?? "");
    return json({ programs: revokeHostShellProgram(context.database, program) });
  });
}
