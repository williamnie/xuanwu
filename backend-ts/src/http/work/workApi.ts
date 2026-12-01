import { cleanString } from "../../util/values.ts";
import { readWorkSummary, WORK_SUMMARY_CONTRACT, WorkSummaryCapacityError } from "../../db/repositories/workSummary.ts";
import { json, HttpError } from "../errors.ts";
import { getProject, ProjectNotFoundError } from "../../db/repositories/projects.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { createHash } from "node:crypto";
import { ManualWorkQueueError } from "../../domain/work/manualWork.ts";
import type { ReadApiContext } from "../readApiContext.ts";
import { readHumanFeedback } from "../../domain/review/humanFeedback.ts";
import { readIssueDecisionProjection } from "../../domain/review/humanReview.ts";
import { queryWorkTimeline } from "../../domain/work/timeline.ts";
import { WORK_STATUSES, WORK_TYPES, type WorkLedgerEntry } from "../../domain/work/contracts.ts";
import { countIssueBackedWorks, getIssueBackedWork, listIssueBackedWorks, workIDToIssueID, applyIssueWorkAction, createIssueBackedWork, updateIssueBackedWork } from "../../domain/work/issueAdapter.ts";
import { attachWorkSchedules } from "./workSchedule.ts";
import { readinessDeclaration, kickProject, requiredString, validateWorkExecutionSelection, auditInput, positiveIssueIDArray, mutationResponse, revisionInput, actionInput } from "./workExecutionSelection.ts";
import { isRemoteProjectCwd } from "../../nodes/projectLocation.ts";
import { withRemoteReferencePrompt } from "../projects/remoteReferencePrompt.ts";
import type { Router } from "../router.ts";
import { declareIssueReadinessRequirements, readIssueReadiness } from "../../domain/readiness/contracts.ts";

export type PageInput = {
  page: number;
  page_size: number;
};

export type WorkCursorV1 = {
  filter_fingerprint: string;
  issue_id: number;
  updated_at: string;
  version: 1;
};

export const WORK_HTTP_POLICY_REF = "xuanwu-work-http-authenticated-write-v1";

export const DEFAULT_PAGE_SIZE = 50;

export const MAX_PAGE_SIZE = 100;

export const MAX_CURSOR_BYTES = 2_048;

export const WORK_WRITE_AUTHORITY = "issues-via-work-adapter";

export function summaryResponse(db: RunnerDatabase, request: Request): Record<string, unknown> {
  const params = new URL(request.url).searchParams;
  const projectID = cleanString(params.get("project_id"));
  if (projectID && !getProject(db, projectID)) throw workError(404, "project_not_found", "Project not found");
  const requestedIncludeProjects = booleanParam(params.get("include_projects"), "include_projects", !projectID);
  if (projectID && requestedIncludeProjects) {
    throw workError(400, "invalid_request", "include_projects=true is invalid with project_id");
  }
  try {
    return {
      contract: WORK_SUMMARY_CONTRACT,
      generated_at: new Date().toISOString(),
      read_authority: WORK_WRITE_AUTHORITY,
      ...readWorkSummary(db, { includeProjects: requestedIncludeProjects, projectId: projectID })
    };
  } catch (error) {
    if (error instanceof WorkSummaryCapacityError) {
      throw workError(409, "project_summary_capacity_exceeded", error.message);
    }
    throw error;
  }
}

export function pagedItemsResponse<T>(
  items: T[],
  total: number,
  page: PageInput,
  extra: Record<string, unknown>
): Record<string, unknown> {
  return {
    ...extra,
    items,
    page: page.page,
    page_size: page.page_size,
    total,
    total_pages: total === 0 ? 0 : Math.ceil(total / page.page_size)
  };
}

export function pageInput(params: URLSearchParams): PageInput {
  return {
    page: positiveIntegerParam(params.get("page"), "page", 1),
    page_size: positiveIntegerParam(params.get("page_size"), "page_size", DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE)
  };
}

export function workFilterFingerprint(input: {
  projectID: string;
  query: string;
  source?: "github" | "manual";
  statuses: string[];
  types: string[];
}): string {
  return createHash("sha256").update(JSON.stringify({
    project_id: input.projectID,
    q: input.query,
    ...(input.source ? { source: input.source } : {}),
    status: [...input.statuses].sort(),
    type: [...input.types].sort()
  })).digest("hex");
}

export function workSourceParam(params: URLSearchParams): "github" | "manual" | undefined {
  if (!params.has("source")) return undefined;
  const values = params.getAll("source");
  if (values.length !== 1 || !["github", "manual"].includes(values[0]!)) {
    throw workError(400, "invalid_request", "source must be github or manual");
  }
  return values[0] as "github" | "manual";
}

export function decodeWorkCursor(value: string, fingerprint: string): WorkCursorV1 {
  if (value.length > MAX_CURSOR_BYTES || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw workError(400, "invalid_cursor", "cursor is invalid");
  }
  try {
    const decoded = Buffer.from(value, "base64url").toString("utf8");
    if (Buffer.from(decoded, "utf8").toString("base64url") !== value) throw new Error("non-canonical cursor");
    const cursor = JSON.parse(decoded) as Record<string, unknown>;
    const keys = Object.keys(cursor).sort();
    if (JSON.stringify(keys) !== JSON.stringify(["filter_fingerprint", "issue_id", "updated_at", "version"])) {
      throw new Error("cursor keys are invalid");
    }
    if (cursor.version !== 1 || typeof cursor.filter_fingerprint !== "string" || cursor.filter_fingerprint !== fingerprint) {
      throw new Error("cursor scope is invalid");
    }
    if (!Number.isSafeInteger(cursor.issue_id) || Number(cursor.issue_id) <= 0) throw new Error("cursor issue id is invalid");
    if (typeof cursor.updated_at !== "string" || cursor.updated_at.length === 0 || cursor.updated_at.length > 64
      || !Number.isFinite(Date.parse(cursor.updated_at))) throw new Error("cursor timestamp is invalid");
    return cursor as unknown as WorkCursorV1;
  } catch {
    throw workError(400, "invalid_cursor", "cursor is invalid or does not match the current filters");
  }
}

export function booleanParam(value: string | null, field: string, fallback: boolean): boolean {
  const raw = cleanString(value).toLowerCase();
  if (raw === "") return fallback;
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  throw workError(400, "invalid_request", `${field} must be true or false`);
}

export function positiveIntegerParam(value: string | null, field: string, fallback: number, maximum?: number): number {
  const raw = cleanString(value);
  if (raw === "") return fallback;
  if (!/^[0-9]+$/.test(raw)) throw workError(400, "invalid_request", `${field} must be a positive integer`);
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw workError(400, "invalid_request", `${field} must be a positive integer`);
  }
  if (maximum !== undefined && parsed > maximum) {
    throw workError(400, "invalid_request", `${field} must not exceed ${maximum}`);
  }
  return parsed;
}

export function enumParams<const T extends readonly string[]>(params: URLSearchParams, key: string, values: T): T[number][] {
  const requested = params.getAll(key)
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);
  const invalid = requested.filter((value) => !values.includes(value as T[number]));
  if (invalid.length > 0) throw workError(400, "invalid_request", `${key} is invalid`);
  return [...new Set(requested)] as T[number][];
}

export function enumParam<const T extends readonly string[]>(
  value: string | null,
  values: T,
  fallback: T[number],
  field: string
): T[number] {
  const requested = cleanString(value);
  if (requested === "") return fallback;
  if (!values.includes(requested as T[number])) throw workError(400, "invalid_request", `${field} is invalid`);
  return requested as T[number];
}

export async function workResponse(write: () => unknown | Promise<unknown>): Promise<Response> {
  try {
    const output = await write();
    return output instanceof Response ? output : json(output);
  } catch (error) {
    return workErrorResponse(error);
  }
}

export class WorkHttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "WorkHttpError";
  }
}

export function workError(status: number, code: string, message: string): WorkHttpError {
  return new WorkHttpError(status, code, message);
}

export function workErrorResponse(error: unknown): Response {
  if (error instanceof ManualWorkQueueError) return json({ code: "manual_work", message: error.message }, { status: 409 });
  if (error instanceof WorkHttpError) {
    return json({ code: error.code, message: error.message }, { status: error.status });
  }
  if (error instanceof ProjectNotFoundError) {
    return json({ code: "project_not_found", message: "Project not found" }, { status: 404 });
  }
  if (error instanceof Error && (
    error.message.startsWith("依赖 Issue #") || error.message.startsWith("Dependency issue #") ||
    error.message.startsWith("depends_on_issue_ids")
  )) {
    return json({ code: "invalid_request", message: error.message }, { status: 400 });
  }
  if (error instanceof Error && error.message.includes("conflicts with another command")) {
    return json({
      code: "work_event_conflict",
      message: "Work audit event conflicts with another command"
    }, { status: 409 });
  }
  return json({ code: "internal_error", message: "Internal server error" }, { status: 500 });
}

export function boardResponse(db: RunnerDatabase, request: Request, context: ReadApiContext): Record<string, unknown> {
  const params = new URL(request.url).searchParams;
  const source = workSourceParam(params);
  const query = cleanString(params.get("q")).toLowerCase();
  const projectID = cleanString(params.get("project_id"));
  if (projectID && !getProject(db, projectID)) throw workError(404, "project_not_found", "Project not found");
  const pageSize = positiveIntegerParam(params.get("page_size"), "page_size", 20, MAX_PAGE_SIZE);
  const sort = enumParam(
    params.get("sort"),
    ["created_at", "status", "title", "updated_at"] as const,
    "updated_at",
    "sort"
  );
  const order = enumParam(params.get("order"), ["asc", "desc"] as const, "desc", "order");
  const requestedStatuses = enumParams(params, "status", WORK_STATUSES);
  const statuses = requestedStatuses.length > 0 ? requestedStatuses : [...WORK_STATUSES];
  const page = { page: 1, page_size: pageSize };
  const lanes = Object.fromEntries(statuses.map((status) => {
    const filter = {
      limit: pageSize,
      offset: 0,
      projectId: projectID,
      sort,
      sortOrder: order,
      source,
      query,
      statuses: [status]
    };
    const total = countIssueBackedWorks(db, filter);
    return [status, pagedItemsResponse(attachWorkSchedules(context, listIssueBackedWorks(db, filter)), total, page, {})];
  }));
  return {
    lanes,
    page_size: pageSize,
    project_id: projectID,
    sort: { field: sort, order }
  };
}

export function listResponse(db: RunnerDatabase, request: Request, context: ReadApiContext): Record<string, unknown> {
  const params = new URL(request.url).searchParams;
  const projectID = cleanString(params.get("project_id"));
  if (projectID && !getProject(db, projectID)) throw workError(404, "project_not_found", "Project not found");
  const statuses = enumParams(params, "status", WORK_STATUSES);
  const types = enumParams(params, "type", WORK_TYPES);
  const source = workSourceParam(params);
  const query = cleanString(params.get("q")).toLowerCase();
  const sort = enumParam(
    params.get("sort"),
    ["created_at", "status", "title", "updated_at"] as const,
    "updated_at",
    "sort"
  );
  const order = enumParam(params.get("order"), ["asc", "desc"] as const, "desc", "order");
  const cursorText = cleanString(params.get("cursor"));
  if (cursorText && (sort !== "updated_at" || order !== "desc")) {
    throw workError(400, "cursor_sort_unsupported", "cursor only supports updated_at desc");
  }
  const page = pageInput(params);
  const fingerprint = workFilterFingerprint({ projectID, query, source, statuses, types });
  const cursor = cursorText ? decodeWorkCursor(cursorText, fingerprint) : undefined;
  const typeMatches = types.length === 0 || types.includes("engineering_task");
  const filter = {
    cursorIssueId: cursor?.issue_id,
    cursorUpdatedAt: cursor?.updated_at,
    limit: cursor ? page.page_size + 1 : page.page_size,
    offset: cursor ? 0 : (page.page - 1) * page.page_size,
    projectId: projectID,
    query,
    sort,
    sortOrder: order,
    source,
    statuses
  };
  const total = typeMatches ? countIssueBackedWorks(db, {
    ...filter,
    cursorIssueId: undefined,
    cursorUpdatedAt: undefined,
    limit: undefined,
    offset: undefined
  }) : 0;
  const loaded = typeMatches ? listIssueBackedWorks(db, filter) : [];
  const items = cursor ? loaded.slice(0, page.page_size) : loaded;
  const hasMore = cursor ? loaded.length > page.page_size : page.page * page.page_size < total;
  const last = items.at(-1);
  return pagedItemsResponse(attachWorkSchedules(context, items), total, page, {
    filters: { project_id: projectID, q: query, status: statuses, type: types, ...(source ? { source } : {}) },
    has_more: hasMore,
    next_cursor: hasMore && last ? encodeWorkCursor({
      filter_fingerprint: fingerprint,
      issue_id: workIDToIssueID(last.id),
      updated_at: last.updated_at,
      version: 1
    }) : "",
    sort: { field: sort, order }
  });
}

export function detailResponse(db: RunnerDatabase, request: Request, context: ReadApiContext): Record<string, unknown> {
  const work = requireWork(db, workID(request));
  const decision = readIssueDecisionProjection(db, workIDToIssueID(work.id));
  return {
    decision,
    feedback: readHumanFeedback(db, workIDToIssueID(work.id), decision),
    work: attachWorkSchedules(context, [work])[0]
  };
}

export function timelineResponse(db: RunnerDatabase, request: Request): Record<string, unknown> {
  const work = requireWork(db, workID(request));
  const params = new URL(request.url).searchParams;
  try {
    const result = queryWorkTimeline(db, work.id, {
        cursor: cleanString(params.get("cursor")) || undefined,
        limit: positiveIntegerParam(params.get("limit"), "limit", 50, 500)
      });
    return {
      has_more: result.has_more,
      items: result.items.map(compactTimelineItem),
      next_cursor: result.next_cursor
    };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Work timeline cursor")) {
      throw workError(400, "invalid_cursor", error.message);
    }
    throw error;
  }
}

export function compactTimelineItem(item: ReturnType<typeof queryWorkTimeline>["items"][number]) {
  return {
    id: item.id,
    kind: item.kind,
    occurred_at: item.occurred_at,
    status: item.status,
    summary: item.summary,
    title: item.title
  };
}

export function requireWork(db: RunnerDatabase, id: string): WorkLedgerEntry {
  const canonical = canonicalWorkID(id);
  const work = getIssueBackedWork(db, canonical);
  if (!work) throw workError(404, "work_not_found", "Work not found");
  return work;
}

export function canonicalWorkID(value: string): WorkLedgerEntry["id"] {
  try {
    workIDToIssueID(value);
    return value as WorkLedgerEntry["id"];
  } catch {
    throw workError(400, "invalid_work_id", "Work id is invalid");
  }
}

export function workID(request: Request): string {
  const parts = pathParts(request);
  const raw = parts[parts.indexOf("works") + 1] ?? "";
  if (raw === "") throw workError(400, "invalid_work_id", "Work id is invalid");
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    throw workError(400, "invalid_work_id", "Work id is invalid");
  }
}

export function pathParts(request: Request): string[] {
  return new URL(request.url).pathname.split("/").filter(Boolean);
}

export function encodeWorkCursor(cursor: WorkCursorV1): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export async function objectBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const value = await request.json() as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw workError(400, "invalid_request", "Request body must be a JSON object");
    }
    return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof WorkHttpError) throw error;
    throw workError(400, "invalid_json", "Request body is not valid JSON");
  }
}

export function assertKeys(body: Record<string, unknown>, allowed: string[]): void {
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw workError(400, "invalid_request", `Unsupported fields: ${unknown.sort().join(", ")}`);
  }
}

export function registerWorkRoutes(router: Router, context: ReadApiContext): void {
  const readDatabase = context.readDatabase ?? context.database;
  router.get("/api/works/summary", (request) => workResponse(() => summaryResponse(readDatabase, request)));
  router.get("/api/works", (request) => workResponse(() => listResponse(readDatabase, request, context)));
  router.get("/api/works/board", (request) => workResponse(() => boardResponse(readDatabase, request, context)));
  router.get("/api/works/:id", (request) => workResponse(() => detailResponse(readDatabase, request, context)));
  router.get("/api/works/:id/timeline", (request) => (
    workResponse(() => timelineResponse(readDatabase, request))
  ));
  router.put("/api/works/:id/readiness-requirements", async (request) => workResponse(async () => {
    const work = requireWork(context.database, workID(request));
    const body = await objectBody(request);
    assertKeys(body, ["audit", "requirements", "schema_version", "work_id"]);
    const declaration = readinessDeclaration(body, work);
    const result = declareIssueReadinessRequirements(context.database, workIDToIssueID(work.id), declaration);
    kickProject(context, work);
    return {
      mutation: { event_id: result.event_id, replayed: result.replayed },
      readiness: readIssueReadiness(context.database, workIDToIssueID(work.id)),
      work
    };
  }));
  router.post("/api/works", async (request) => workResponse(async () => {
    const body = await objectBody(request);
    const projectID = requiredString(body.project_id, "project_id");
    const project = getProject(context.database, projectID);
    if (!project) throw workError(404, "project_not_found", "Project not found");
    assertKeys(body, ["agent_profile_id", "audit", "depends_on_issue_ids", "goal", "project_id", "status", "title", "type",
      ...(isRemoteProjectCwd(project.cwd) ? ["references"] : [])]);
    const agentProfileID = cleanString(body.agent_profile_id);
    validateWorkExecutionSelection(context, project, agentProfileID);
    const type = cleanString(body.type) || "engineering_task";
    if (!WORK_TYPES.includes(type as typeof WORK_TYPES[number])) {
      throw workError(400, "invalid_request", "type is invalid");
    }
    if (type !== "engineering_task") {
      throw workError(
        409,
        "work_authority_restriction",
        "objective Work creation is unavailable while Issues remain the write authority"
      );
    }
    const status = cleanString(body.status) || "triage";
    if (status !== "triage" && status !== "todo") {
      throw workError(400, "invalid_request", "status must be triage or todo when creating Work");
    }
    const result = createIssueBackedWork(context.database, {
      agent_profile_id: agentProfileID,
      audit: auditInput(body.audit),
      depends_on_issue_ids: positiveIssueIDArray(body.depends_on_issue_ids),
      goal: await resolveWorkGoal(project.cwd, body),
      project_id: projectID,
      status,
      ...(cleanString(body.title) ? { title: cleanString(body.title) } : {}),
      type
    });
    kickProject(context, result.work);
    return mutationResponse(result, 201);
  }));
  router.patch("/api/works/:id", async (request) => workResponse(async () => {
    const work = requireWork(context.database, workID(request));
    const body = await objectBody(request);
    const referenceCwd = getProject(context.database, work.owner.project_id)?.cwd ?? "";
    assertKeys(body, ["agent_profile_id", "audit", "depends_on_issue_ids", "expected_revision", "goal", "title",
      ...(isRemoteProjectCwd(referenceCwd) ? ["references"] : [])]);
    if (Object.hasOwn(body, "references") && !Object.hasOwn(body, "goal")) throw workError(400, "invalid_request", "references requires goal");
    const requestedAgentProfileID = Object.hasOwn(body, "agent_profile_id") ? cleanString(body.agent_profile_id) : undefined;
    if (work.status === "in_progress" && requestedAgentProfileID !== undefined && requestedAgentProfileID !== (work.agent_profile_id ?? "")) {
      throw workError(409, "running_work_profile_locked", "running Work agent_profile_id cannot be changed");
    }
    if (Object.hasOwn(body, "agent_profile_id")) {
      const project = getProject(context.database, work.owner.project_id);
      if (!project) throw workError(404, "project_not_found", "Project not found");
      validateWorkExecutionSelection(context, project, requestedAgentProfileID ?? "");
    }
    const patch = {
      ...(requestedAgentProfileID !== undefined ? { agent_profile_id: requestedAgentProfileID } : {}),
      ...(Object.hasOwn(body, "depends_on_issue_ids")
        ? { depends_on_issue_ids: positiveIssueIDArray(body.depends_on_issue_ids) ?? [] }
        : {}),
      ...(Object.hasOwn(body, "goal") ? { goal: await resolveWorkGoal(referenceCwd, body) } : {}),
      ...(Object.hasOwn(body, "title") && cleanString(body.title) ? { title: cleanString(body.title) } : {})
    };
    if (Object.keys(patch).length === 0) throw workError(400, "invalid_request", "Work patch is empty");
    const result = updateIssueBackedWork(context.database, {
      audit: auditInput(body.audit),
      expected_revision: revisionInput(body.expected_revision),
      patch,
      work_id: work.id
    });
    return mutationResponse(result);
  }));
  router.post("/api/works/:id/actions/:action", async (request) => workResponse(async () => {
    const work = requireWork(context.database, workID(request));
    const action = actionInput(request);
    const body = await objectBody(request);
    assertKeys(body, ["audit", "expected_revision"]);
    const result = applyIssueWorkAction(context.database, {
      action,
      audit: auditInput(body.audit),
      expected_revision: revisionInput(body.expected_revision),
      work_id: work.id
    });
    if (result.applied) kickProject(context, result.work);
    return mutationResponse(result);
  }));
}

async function resolveWorkGoal(cwd: string, body: Record<string, unknown>): Promise<string> {
  const goal = requiredString(body.goal, "goal");
  if (Object.hasOwn(body, "references") && !Array.isArray(body.references)) throw workError(400, "invalid_request", "references must be an array");
  try { return await withRemoteReferencePrompt(cwd, goal, body.references); }
  catch (error) {
    if (error instanceof HttpError) throw workError(error.status, "remote_reference_unavailable", error.message);
    throw error;
  }
}
