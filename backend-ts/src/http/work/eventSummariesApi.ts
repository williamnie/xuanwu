import type { RunnerDatabase } from "../../db/database.ts";
import { queryEventSummaries } from "../../events/eventSummaryQuery.ts";
import { HttpError } from "../errors.ts";
import type { Router } from "../router.ts";
import { cleanString } from "../../util/values.ts";
import { readResponse as eventSummaryResponse, eventTypeParams as eventTypes } from "../readApiRoutes.ts";
import { bt } from "../../i18n/text.ts";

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
    throw new HttpError(400, bt("b.http.work.eventSummariesApi.1"));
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
  if (!match) throw new HttpError(400, bt("b.http.work.eventSummariesApi.2"));
  return Number(match[1]);
}

function optionalPositiveInteger(value: string | null, label: string, maximum?: number): number | undefined {
  const raw = cleanString(value);
  if (!raw) return undefined;
  if (!/^\d+$/.test(raw)) throw new HttpError(400, bt("b.http.work.eventSummariesApi.3", { label }));
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new HttpError(400, bt("b.http.work.eventSummariesApi.3", { label }));
  if (maximum !== undefined && parsed > maximum) throw new HttpError(400, bt("b.http.work.eventSummariesApi.4", { label, maximum }));
  return parsed;
}
