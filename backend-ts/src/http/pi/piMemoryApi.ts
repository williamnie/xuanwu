import { getProject } from "../../db/repositories/projects.ts";
import { memoryReflectionEnabled, setMemoryReflectionEnabled } from "../../pi/memory/memoryReflectionQueue.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import {
  confirmInferredMemory,
  deletePiMemoryItem,
  getPiMemoryItem,
  listPiMemoryItems,
  listPiMemoryHistory,
  rejectInferredMemory,
  rememberPiMemoryItem,
  updatePiMemoryItem,
  type PiMemoryItemFilter,
  type PiMemoryItemInput
} from "../../db/repositories/pi.ts";
import { applyPiMemoryBatchAction, type PiMemoryBatchAction } from "../../pi/memory/memoryLifecycle.ts";
import { assertMemoryContentSafe, memoryCategory, reusableMemoryRejection } from "../../pi/memory/memoryPolicy.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { readMemoryDiagnostics } from "./piMemoryDiagnostics.ts";
import { cleanString } from "../../util/values.ts";

type PiMemoryContext = { database: RunnerDatabase };

export function registerPiMemoryRoutes(router: Router, context: PiMemoryContext): void {
  router.get("/api/projects/:id/pi/memory-diagnostics", request =>
    json(readMemoryDiagnostics(context.database, request, reflectionProjectID(context, request))));
  router.get("/api/projects/:id/pi/memory-reflection", request => {
    const projectID = reflectionProjectID(context, request);
    return json({ project_id: projectID, enabled: memoryReflectionEnabled(context.database, projectID) });
  });
  router.put("/api/projects/:id/pi/memory-reflection", async request => {
    const projectID = reflectionProjectID(context, request);
    const body = await parseObjectBody(request);
    if (typeof body.enabled !== "boolean" || Object.keys(body).length !== 1) throw new HttpError(400, "enabled must be boolean");
    setMemoryReflectionEnabled(context.database, projectID, body.enabled);
    return json({ project_id: projectID, enabled: body.enabled });
  });
  router.get("/api/pi/memory", (request) => json(listPiMemoryItems(context.database, memoryFilter(request))
    .map((item) => ({ ...item, category: memoryCategory(item.kind) }))));
  router.get("/api/pi/memory/digest", () => retiredReviewQueueResponse());
  router.get("/api/pi/memory/:id/history", (request) => json(listPiMemoryHistory(context.database, memoryID(request))));
  router.post("/api/pi/memory", async (request) => createMemoryResponse(context, request));
  router.post("/api/pi/memory/batch", async (request) => batchMemoryResponse(context, request));
  router.post("/api/pi/memory/candidates", () => retiredReviewQueueResponse());
  router.post("/api/pi/memory/:id/approve", () => retiredReviewQueueResponse());
  router.post("/api/pi/memory/:id/promote", () => retiredReviewQueueResponse());
  // TD-4 第 7 节：推断记忆的确认 / 否决；不是已退役审核队列的恢复，推断记忆不确认也照常生效。
  router.post("/api/pi/memory/:id/confirm", async (request) => confirmMemoryResponse(context, request));
  router.post("/api/pi/memory/:id/reject", async (request) => rejectMemoryResponse(context, request));
  router.post("/api/pi/memory/:id/enable", (request) => enableMemoryResponse(context, request));
  router.post("/api/pi/memory/:id/disable", (request) => disableMemoryResponse(context, request));
  router.post("/api/pi/memory/:id/pin", (request) => pinMemoryResponse(context, request));
  router.post("/api/pi/memory/:id/forget", (request) => forgetMemoryResponse(context, request));
  router.patch("/api/pi/memory/:id", async (request) => patchMemoryResponse(context, request));
  router.delete("/api/pi/memory/:id", (request) => deleteMemoryResponse(context, request));
}

async function batchMemoryResponse(context: PiMemoryContext, request: Request): Promise<Response> {
  const body = await parseObjectBody(request);
  return writeResponse(() => applyPiMemoryBatchAction(context.database, {
    action: batchAction(body.action),
    ids: idList(body.ids)
  }));
}

async function createMemoryResponse(context: PiMemoryContext, request: Request): Promise<Response> {
  const raw = await parseObjectBody(request);
  const body = normalizeMemoryInput(raw, true);
  assertReusableManualMemory(body);
  body.disabled = 0;
  markUserMemory(body);
  return writeResponse(() => rememberPiMemoryItem(context.database, body, {
    reenable: raw.reenable === true, expectedRevision: expectedRevision(raw)
  }), 201);
}

async function confirmMemoryResponse(context: PiMemoryContext, request: Request): Promise<Response> {
  const id = memoryID(request);
  if (!getPiMemoryItem(context.database, id)) throw new HttpError(404, "资源不存在");
  const raw = await parseObjectBody(request);
  const unknown = Object.keys(raw).filter((key) => !["content", "expected_revision"].includes(key));
  if (unknown.length) throw new HttpError(400, `unsupported confirm fields: ${unknown.join(", ")}`);
  let content: string | undefined;
  if (hasValue(raw, "content")) {
    if (typeof raw.content !== "string" || cleanString(raw.content) === "") throw new HttpError(400, "content must be a non-empty string");
    content = cleanString(raw.content);
    assertSafeContent(content);
  }
  return writeResponse(() => confirmInferredMemory(context.database, id, {
    content, confirmedBy: "manual_settings", expectedRevision: expectedRevision(raw)
  }));
}

async function rejectMemoryResponse(context: PiMemoryContext, request: Request): Promise<Response> {
  const id = memoryID(request);
  if (!getPiMemoryItem(context.database, id)) throw new HttpError(404, "资源不存在");
  const raw = await parseObjectBody(request);
  return writeResponse(() => rejectInferredMemory(context.database, id, { expectedRevision: expectedRevision(raw) }));
}

async function patchMemoryResponse(context: PiMemoryContext, request: Request): Promise<Response> {
  const id = memoryID(request);
  const current = getPiMemoryItem(context.database, id);
  if (!current) throw new HttpError(404, "资源不存在");
  const raw = await parseObjectBody(request);
  if (current.authority === "source_inferred") return patchInferredMemoryResponse(context, id, raw);
  const body = normalizeMemoryInput(raw, false);
  assertReusableManualMemory({ ...getPiMemoryItem(context.database, id), ...body });
  if (hasValue(raw, "content") || hasValue(raw, "kind")) markUserMemory(body);
  return writeResponse(() => updatePiMemoryItem(context.database, id, body, { expectedRevision: expectedRevision(raw) }));
}

// TD-4 第 7 节“编辑但不确认”：只改正文并记历史，authority 保持 source_inferred。
function patchInferredMemoryResponse(context: PiMemoryContext, id: string, raw: Record<string, unknown>): Promise<Response> {
  const unknown = Object.keys(raw).filter((key) => !["content", "expected_revision"].includes(key));
  if (unknown.length) throw new HttpError(400, `inferred memory edits accept only content; confirm to change authority (got ${unknown.join(", ")})`);
  if (typeof raw.content !== "string" || cleanString(raw.content) === "") throw new HttpError(400, "content must be a non-empty string");
  const content = cleanString(raw.content);
  assertSafeContent(content);
  return writeResponse(() => updatePiMemoryItem(context.database, id, { content }, { expectedRevision: expectedRevision(raw) }));
}

function markUserMemory(body: PiMemoryItemInput): void {
  body.authority = "user_explicit";
  body.authorized_by = "manual_settings";
  body.authorized_at = new Date().toISOString();
}

function expectedRevision(input: Record<string, unknown>): number | undefined {
  if (!hasValue(input, "expected_revision")) return undefined;
  const value = input.expected_revision;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new HttpError(400, "expected_revision must be a positive integer");
  return value;
}

function enableMemoryResponse(context: PiMemoryContext, request: Request): Promise<Response> {
  const id = memoryID(request);
  const item = getPiMemoryItem(context.database, id);
  if (!item) throw new HttpError(404, "资源不存在");
  assertReusableManualMemory(item);
  return writeResponse(() => updatePiMemoryItem(context.database, id, { disabled: 0 }));
}

function disableMemoryResponse(context: PiMemoryContext, request: Request): Promise<Response> {
  const id = memoryID(request);
  if (!getPiMemoryItem(context.database, id)) throw new HttpError(404, "资源不存在");
  return writeResponse(() => updatePiMemoryItem(context.database, id, { disabled: 1 }));
}

function deleteMemoryResponse(context: PiMemoryContext, request: Request): Promise<Response> {
  const id = memoryID(request);
  if (!getPiMemoryItem(context.database, id)) throw new HttpError(404, "资源不存在");
  return writeResponse(() => ({ deleted: deletePiMemoryItem(context.database, id) }));
}

function forgetMemoryResponse(context: PiMemoryContext, request: Request): Promise<Response> {
  const id = memoryID(request);
  if (!getPiMemoryItem(context.database, id)) throw new HttpError(404, "资源不存在");
  return writeResponse(() => ({ forgotten: deletePiMemoryItem(context.database, id) }));
}

function pinMemoryResponse(context: PiMemoryContext, request: Request): Promise<Response> {
  const id = memoryID(request);
  if (!getPiMemoryItem(context.database, id)) throw new HttpError(404, "资源不存在");
  return writeResponse(() => updatePiMemoryItem(context.database, id, { pinned: 1 }));
}

async function writeResponse(write: () => unknown | Promise<unknown>, status = 200): Promise<Response> {
  try {
    return json(await write(), { status });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof Error) throw new HttpError(400, error.message);
    throw error;
  }
}

async function parseObjectBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await parseJsonBody(request);
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  } catch (error) {
    if (error instanceof HttpError) throw new HttpError(400, "请求体不是合法 JSON");
    throw error;
  }
}

function normalizeMemoryInput(input: Record<string, unknown>, isCreate: boolean): PiMemoryItemInput {
  const output: PiMemoryItemInput = {};
  for (const field of STRING_FIELDS) {
    if (hasValue(input, field)) output[field] = cleanString(input[field]);
  }
  for (const field of FLAG_FIELDS) {
    if (hasValue(input, field)) output[field] = integerFlag(input[field]);
  }
  if (hasValue(input, "occurrence_count")) output.occurrence_count = positiveInteger(input.occurrence_count);
  if (hasValue(output as Record<string, unknown>, "content")) assertSafeContent(cleanString(output.content));
  if (isCreate && cleanString(output.id) === "") output.id = crypto.randomUUID();
  return output;
}

function assertSafeContent(content: string): void {
  try {
    assertMemoryContentSafe(content);
  } catch (error) {
    if (error instanceof Error) throw new HttpError(400, error.message);
    throw error;
  }
}

const STRING_FIELDS = [
  "id", "memory_type", "layer", "scope", "scope_id", "kind", "content", "source_type", "source_id",
  "citation_type", "citation_id", "citation_label", "citation_url", "confidence", "memory_key", "last_seen_at"
] as const;
const FLAG_FIELDS = ["pinned", "disabled"] as const;

function memoryFilter(request: Request): PiMemoryItemFilter {
  const params = new URL(request.url).searchParams;
  const status = cleanString(params.get("status")).toLowerCase();
  const statusDisabled = statusParam(status);
  const authority = cleanString(params.get("authority"));
  // TD-4 第 7 节：pending_review = 仍生效、尚未被用户确认的推断记忆。
  return {
    authority: status === "pending_review" ? authority || "source_inferred" : authority,
    disabled: statusDisabled ?? disabledParam(params.get("disabled")),
    layer: cleanString(params.get("layer")),
    memoryType: cleanString(params.get("memory_type")),
    scope: cleanString(params.get("scope")),
    scopeId: cleanString(params.get("scope_id"))
  };
}

function statusParam(value: string | null): number | undefined {
  const text = cleanString(value).toLowerCase();
  if (text === "active" || text === "pending_review") return 0;
  if (text === "candidate" || text === "disabled") return 1;
  return undefined;
}

function disabledParam(value: string | null): number | undefined {
  const text = cleanString(value).toLowerCase();
  if (text === "") return undefined;
  return text === "1" || text === "true" ? 1 : 0;
}

function memoryID(request: Request): string {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const value = parts[parts.indexOf("memory") + 1]?.trim() ?? "";
  if (value === "") throw new HttpError(400, "PI memory id 不能为空");
  return decodeURIComponent(value);
}

function hasValue(input: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(input, key) && input[key] !== null && input[key] !== undefined;
}

function batchAction(value: unknown): PiMemoryBatchAction {
  const action = cleanString(value);
  if (["disable", "enable", "forget", "pin"].includes(action)) return action as PiMemoryBatchAction;
  throw new HttpError(400, "不支持的 memory batch action");
}

function assertReusableManualMemory(input: PiMemoryItemInput): void {
  const reason = reusableMemoryRejection({
    confidence: cleanString(input.confidence),
    content: cleanString(input.content),
    evidenceRef: citationReference(input),
    kind: cleanString(input.kind),
    memoryKey: cleanString(input.memory_key),
    scope: cleanString(input.scope),
    source: "manual_settings",
    userAuthorized: true
  });
  if (reason) throw new HttpError(400, reason);
}

function citationReference(input: PiMemoryItemInput): string {
  const type = cleanString(input.citation_type);
  const id = cleanString(input.citation_id);
  return type && id ? `${type}:${id}` : "";
}

function retiredReviewQueueResponse(): never {
  throw new HttpError(410, "memory review queue has been retired; reusable memory is automatic");
}

function idList(value: unknown): string[] {
  if (!Array.isArray(value)) throw new HttpError(400, "memory batch ids 必须是数组");
  return value.map(cleanString).filter(Boolean);
}

function integerFlag(value: unknown): number {
  if (typeof value === "boolean") return value ? 1 : 0;
  return typeof value === "number" && Number.isInteger(value) && value !== 0 ? 1 : 0;
}

function positiveInteger(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 1;
}

function reflectionProjectID(context: PiMemoryContext, request: Request): string {
  const id = decodeURIComponent(new URL(request.url).pathname.split("/")[3] ?? "");
  if (!getProject(context.database, id)) throw new HttpError(404, "project not found");
  return id;
}
