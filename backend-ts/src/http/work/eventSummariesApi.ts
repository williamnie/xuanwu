import type { RunnerDatabase } from "../../db/database.ts";
import { ProjectNotFoundError } from "../../db/repositories/projects.ts";
import { queryEventSummaries } from "../../events/eventSummaryQuery.ts";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";
import { cleanString } from "../../util/values.ts";
import { readResponse as eventSummaryResponse, eventTypeParams as eventTypes } from "../readApiRoutes.ts";

type EventSummariesContext = { database: RunnerDatabase; readDatabase?: RunnerDatabase };

export function registerEventSummaryRoutes(router: Router, context: EventSummariesContext): void {
  router.get("/api/event-summaries", (request) => eventSummaryResponse(() => queryEventSummaries(
    context.readDatabase ?? context.database,
    eventSummaryFilter(request, 100),
    new URL(request.url).searchParams.get("view") === "summary"
  )));
  router.get("/api/issues/:id/event-summaries", (request) => eventSummaryResponse(() => queryEventSummaries(
    context.readDatabase ?? context.database,
    { ...eventSummaryFilter(request), issueID: issueID(request) },
    new URL(request.url).searchParams.get("view") === "summary"
  )));
}

function eventSummaryFilter(request: Request, defaultLimit?: number) {
  const params = new URL(request.url).searchParams;
  const beforeID = optionalPositiveInteger(params.get("before_id"), "before_id");
  const afterID = optionalPositiveInteger(params.get("after_id"), "after_id");
  if (beforeID !== undefined && afterID !== undefined) {
    throw new HttpError(400, "before_id 和 after_id 不能同时使用");
  }
  return {
    afterID,
    beforeID,
    excludeTypes: eventTypes(params, "exclude_type"),
    limit: optionalPositiveInteger(params.get("limit"), "limit", 500) ?? defaultLimit,
    projectID: cleanString(params.get("project_id") || params.get("projectId")),
    types: eventTypes(params, "type")
  };
}

function issueID(request: Request): number {
  const match = /^\/api\/issues\/(\d+)\/event-summaries$/.exec(new URL(request.url).pathname);
  if (!match) throw new HttpError(400, "issue id 必须是正整数");
  return Number(match[1]);
}

function optionalPositiveInteger(value: string | null, label: string, maximum?: number): number | undefined {
  const raw = cleanString(value);
  if (!raw) return undefined;
  if (!/^\d+$/.test(raw)) throw new HttpError(400, `${label} 必须是正整数`);
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new HttpError(400, `${label} 必须是正整数`);
  if (maximum !== undefined && parsed > maximum) throw new HttpError(400, `${label} 不能大于 ${maximum}`);
  return parsed;
}
