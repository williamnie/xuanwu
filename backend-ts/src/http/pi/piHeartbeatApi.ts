import {
  diagnosePiHeartbeat,
  pausePiHeartbeat,
  resumePiHeartbeat
} from "../../db/repositories/pi.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { runPiHeartbeatOnce } from "../../pi/heartbeat/heartbeatOrchestrator.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";
import { cleanString } from "../../util/values.ts";
import { objectBody } from "./piReportsApi.ts";
import { writeResponse, pathPart } from "./piApi.ts";
import { bt } from "../../i18n/text.ts";

type PiHeartbeatApiContext = { database: RunnerDatabase };
type HeartbeatControlAction = "pause" | "resume";

export function registerPiHeartbeatRoutes(router: Router, context: PiHeartbeatApiContext): void {
  router.post("/api/projects/:id/pi/heartbeat/run-once", (request) => runOnceResponse(context, request));
  router.post("/api/projects/:id/pi/heartbeat/pause", (request) => controlResponse(context, request, "pause"));
  router.post("/api/projects/:id/pi/heartbeat/resume", (request) => controlResponse(context, request, "resume"));
  router.get("/api/projects/:id/pi/heartbeat/diagnostics", (request) => diagnosticsResponse(context, request));
}

async function runOnceResponse(context: PiHeartbeatApiContext, request: Request): Promise<Response> {
  const projectID = requireProjectID(context.database, request);
  return writeResponse(async () => runPiHeartbeatOnce({
    database: context.database,
    kind: "project",
    projectID,
    trigger: "api"
  }), 201);
}

async function controlResponse(
  context: PiHeartbeatApiContext,
  request: Request,
  action: HeartbeatControlAction
): Promise<Response> {
  const projectID = requireProjectID(context.database, request);
  const body = await objectBody(request);
  return writeResponse(() => {
    const input = { reason: cleanString(body.reason), scopeId: projectID, scopeType: "project" };
    return action === "pause" ? pausePiHeartbeat(context.database, input) : resumePiHeartbeat(context.database, input);
  });
}

function diagnosticsResponse(context: PiHeartbeatApiContext, request: Request): Response {
  const projectID = requireProjectID(context.database, request);
  return json(diagnosePiHeartbeat(context.database, { scopeId: projectID, scopeType: "project" }));
}

function requireProjectID(db: RunnerDatabase, request: Request): string {
  const id = pathPart(request, "projects");
  if (!getProject(db, id)) throw new HttpError(404, bt("b.http.pi.piHeartbeatApi.1"));
  return id;
}
