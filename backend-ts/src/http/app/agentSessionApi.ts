import type { RunnerDatabase } from "../../db/database.ts";
import type { EventBus } from "../../events/bus.ts";
import { checkAppContract } from "../../app/appContract.ts";
import { readAgentSession, recordAgentSessionReport, validAgentSessionReport } from "../../app/externalAgentSessions.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { requireAutonomyUser } from "../pi/piAutonomyApi.ts";
import { createDeviceToken, deviceToken, scopedDevice } from "./deviceTokens.ts";

export const AGENT_REPORT_PATH = "/api/agent-sessions/report";
const noStore = (value: unknown) => json(value, { headers: { "cache-control": "no-store" } });

/** ADR-XW-0099 2.11: dev-machine hooks report desktop claude / codex sessions; the phone reads them. */
export function registerAgentSessionRoutes(router: Router, db: RunnerDatabase, bus: EventBus, now?: () => Date): void {
  // Desktop-authenticated: mint a token that can only write reports. Revoked like any paired device.
  router.post("/api/agent-sessions/tokens", async request => {
    requireAutonomyUser(request);
    const body = await parseJsonBody(request) as Record<string, unknown> | null;
    const machine = typeof body?.machine === "string" ? body.machine.trim().slice(0, 60) : "";
    if (!machine) throw new HttpError(400, "machine name is required");
    const result = createDeviceToken(db, `开发机 hook · ${machine}`, "agent_report");
    return noStore({ ...result, shown_once: true });
  });
  router.post(AGENT_REPORT_PATH, async request => {
    const token = deviceToken(request);
    const device = token ? scopedDevice(db, token) : null;
    if (!device || device.scope !== "agent_report") throw new HttpError(403, "agent report token required");
    const body = await parseJsonBody(request);
    const reports = Array.isArray(body) ? body : [body];
    if (reports.length > 200 || !reports.every(validAgentSessionReport)) throw new HttpError(400, "invalid agent session report");
    for (const report of reports) recordAgentSessionReport(db, device.id, report, now?.());
    bus.publish({ type: "app.feed_changed" });
    return noStore({ ok: true, accepted: reports.length });
  });
  router.get("/api/app/agent-sessions/:id", request => {
    const id = decodeURIComponent(new URL(request.url).pathname.split("/").at(-1)!);
    const session = readAgentSession(db, id);
    if (!session) throw new HttpError(404, "session not found");
    const errors = checkAppContract("app.agent_session.v1", session);
    if (errors.length) throw new HttpError(500, `agent session contract: ${errors[0]}`);
    return noStore(session);
  });
}
