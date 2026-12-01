import type { RunnerDatabase } from "../../db/database.ts";
import {
  getPiAction,
  listPiActionEvents
} from "../../db/repositories/pi.ts";
import type { EventBus } from "../../events/bus.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../../providers/types.ts";
import type { ProjectLoopStarter } from "./piActionDispatch.ts";
import type { RunnerConfig } from "../../config/env.ts";
import type { SystemRestartAuditEvent } from "../system/systemRestartApi.ts";
import {
  LEGACY_ATTENTION_MUTATION_HEADERS,
  resolveInternalActionDecision
} from "../work/attentionDecisionService.ts";
import type { Router } from "../router.ts";

import { piActionPage } from "./piActionPages.ts";
import { bt } from "../../i18n/text.ts";

type PiActionsContext = {
  auditSystemRestart?: (event: SystemRestartAuditEvent) => void;
  bus?: EventBus;
  config?: RunnerConfig;
  database: RunnerDatabase;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
  restartDelayMs?: number;
  restartProcess?: () => void;
  startProjectLoop?: ProjectLoopStarter;
  supervisorManaged?: boolean;
};

export function registerPiActionRoutes(router: Router, context: PiActionsContext): void {
  router.get("/api/pi/actions", (request) => json(piActionPage(context.database, request, false)));
  router.get("/api/pi/actions/:id", (request) => actionResponse(context, request));
  router.get("/api/pi/actions/:id/events", (request) => json(listPiActionEvents(context.database, { actionId: actionID(request) })));
  router.get("/api/pi/audit-events", (request) => json(piActionPage(context.database, request, true)));
  router.post("/api/pi/actions/:id/approve", (request) => legacyActionDecision(context, request, "approve"));
  router.post("/api/pi/actions/:id/reject", (request) => legacyActionDecision(context, request, "reject"));
  router.post("/api/pi/actions/:id/request-changes", (request) => legacyActionDecision(context, request, "request_changes"));
  router.post("/api/pi/actions/:id/snooze", (request) => legacyActionDecision(context, request, "snooze"));
  router.post("/api/pi/actions/:id/execute", (request) => legacyActionDecision(context, request, "execute"));
}

function actionResponse(context: PiActionsContext, request: Request): Response {
  const action = getPiAction(context.database, actionID(request));
  if (!action) throw new HttpError(404, bt("b.http.pi.piActionsApi.1"));
  return json(action);
}

async function legacyActionDecision(context: PiActionsContext, request: Request, action: string): Promise<Response> {
  const body = await parseObjectBody(request);
  const result = await resolveInternalActionDecision(context, actionID(request), action, body);
  return json(result, { headers: LEGACY_ATTENTION_MUTATION_HEADERS });
}

function actionID(request: Request): string {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const value = parts[parts.indexOf("actions") + 1]?.trim() ?? "";
  if (value === "") throw new HttpError(400, bt("b.http.pi.piActionsApi.2"));
  return decodeURIComponent(value);
}

async function parseObjectBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await parseJsonBody(request);
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  } catch (error) {
    if (error instanceof HttpError) return {};
    throw error;
  }
}
