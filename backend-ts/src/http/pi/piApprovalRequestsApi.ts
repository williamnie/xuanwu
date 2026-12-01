import type { RunnerDatabase } from "../../db/database.ts";
import { getPiApprovalRequest, listPiApprovalRequests } from "../../db/repositories/pi/approvalRequests.ts";
import type { EventBus } from "../../events/bus.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../../providers/types.ts";
import { HttpError, json } from "../errors.ts";
import {
  LEGACY_ATTENTION_MUTATION_HEADERS,
  resolveProviderApprovalDecision
} from "../work/attentionDecisionService.ts";
import type { Router } from "../router.ts";
import { cleanString } from "../../util/values.ts";
import { objectBody } from "./piSkillCandidatesApi.ts";
import { bt } from "../../i18n/text.ts";

type PiApprovalRequestsContext = {
  bus?: EventBus;
  database: RunnerDatabase;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
};

export function registerPiApprovalRequestRoutes(router: Router, context: PiApprovalRequestsContext): void {
  router.get("/api/pi/approval-requests", (request) => json(listApprovalRequests(context.database, request)));
  router.get("/api/pi/approval-requests/:id", (request) => approvalDetail(context.database, request));
  router.post("/api/pi/approval-requests/:id/resolve", async (request) => {
    const requestID = approvalRequestID(request);
    const body = await objectBody(request);
    const result = await resolveProviderApprovalDecision(context, requestID, "resolve", body);
    return json(result, { headers: LEGACY_ATTENTION_MUTATION_HEADERS });
  });
}

function approvalDetail(db: RunnerDatabase, request: Request): Response {
  const approval = getPiApprovalRequest(db, approvalRequestID(request));
  if (!approval) throw new HttpError(404, bt("b.http.pi.piApprovalRequestsApi.1"));
  return json(approval);
}

function listApprovalRequests(db: RunnerDatabase, request: Request) {
  const params = new URL(request.url).searchParams;
  const status = cleanString(params.get("status"));
  const rows = listPiApprovalRequests(db, {
    issueId: positiveID(params.get("issue_id")),
    projectId: cleanString(params.get("project_id")),
    provider: cleanString(params.get("provider")),
    runId: cleanString(params.get("run_id")),
    sessionId: cleanString(params.get("session_id") ?? params.get("sessionId")),
    threadId: cleanString(params.get("thread_id") ?? params.get("threadId"))
  });
  if (status === "open") return rows.filter((row) => ["pending", "delivered", "resolve_failed"].includes(row.status));
  if (status !== "") return rows.filter((row) => row.status === status);
  return rows;
}

function approvalRequestID(request: Request): string {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const value = parts[parts.indexOf("approval-requests") + 1]?.trim() ?? "";
  if (value === "") throw new HttpError(400, bt("b.http.pi.piApprovalRequestsApi.2"));
  return decodeURIComponent(value);
}

function positiveID(value: string | null): number | undefined {
  const text = cleanString(value);
  if (text === "") return undefined;
  const id = Number(text);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}
