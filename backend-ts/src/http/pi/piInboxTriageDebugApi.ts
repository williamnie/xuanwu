/**
 * TD-5 第 7 节"处理记录 · 分拣调试"的 HTTP 入口（TD-1 S5 的 run 数据 + TD-1 10.2 标注集）。
 *
 * - 读：分拣 run 列表（跨会话，可按会话 / 状态 / 是否已标注筛选）、单个 run 的输入（上下文快照）、输出、
 *   校验说明、token 与结论；全部标注按 TD-1 标注集格式导出。
 * - 写：标注"判断错了"及期望结论（每个 run 一条，再标即覆盖）、撤销标注。
 *
 * 写操作只接受用户，托管执行者 403（与 piInboxApi 同一规则）；每次写入记 `pi_action_events` 审计，备注只记长度。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getContextBundle } from "../../db/repositories/contextBundles.ts";
import { getInboxChat, type InboxChatRecord } from "../../db/repositories/inbox/inboxChats.ts";
import { listInboxDecisionsByRun, type InboxDecisionRecord } from "../../db/repositories/inbox/inboxDecisions.ts";
import {
  ANNOTATION_CONCLUSIONS, ANNOTATION_NOTE_MAX_CHARS, deleteInboxTriageAnnotation, getInboxTriageAnnotation,
  listInboxTriageAnnotations, listInboxTriageAnnotationsByRuns, listInboxTriageRunPage, upsertInboxTriageAnnotation,
  type AnnotationConclusion, type InboxTriageAnnotationRecord
} from "../../db/repositories/inbox/inboxTriageAnnotations.ts";
import { getInboxTriageRun, type InboxTriageRunRecord, type InboxTriageRunStatus } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { redactAuditText } from "../../db/repositories/pi/auditRedaction.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { PREDICTION_PRIORITY } from "../../pi/inbox/replay/replayMetrics.ts";
import { cleanString } from "../../util/values.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";

export type PiInboxTriageDebugContext = { database: RunnerDatabase; now?: () => Date };

type JsonObject = Record<string, unknown>;

const RUN_STATUSES: InboxTriageRunStatus[] = ["running", "applied", "invalid", "failed", "skipped"];
/** 有结论的 run 才能标注：running 还没结果，failed 没有落地任何结论。 */
const ANNOTATABLE_STATUSES = new Set<InboxTriageRunStatus>(["applied", "invalid", "skipped"]);
const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
export const TRIAGE_LABELS_SCHEMA = "inbox.triage.labels.v1";

export function registerPiInboxTriageDebugRoutes(router: Router, context: PiInboxTriageDebugContext): void {
  router.get("/api/pi/inbox/triage-runs", (request) => json(runList(context, request)));
  router.get("/api/pi/inbox/triage-runs/:id", (request) => json(runDetail(context, request)));
  router.put("/api/pi/inbox/triage-runs/:id/annotation", (request) => putAnnotation(context, request));
  router.delete("/api/pi/inbox/triage-runs/:id/annotation", (request) => removeAnnotation(context, request));
  router.get("/api/pi/inbox/triage-annotations", () => json(exportLabels(context.database)));
}

// ---- 读 ----

function runList(context: PiInboxTriageDebugContext, request: Request): JsonObject {
  const params = new URL(request.url).searchParams;
  const status = (params.get("status") ?? "").trim();
  if (status !== "" && !RUN_STATUSES.includes(status as InboxTriageRunStatus)) throw new HttpError(400, "status 不合法");
  const annotatedParam = (params.get("annotated") ?? "").trim();
  if (!["", "1", "0"].includes(annotatedParam)) throw new HttpError(400, "annotated 只能是 1 或 0");
  const chatParam = (params.get("chat_id") ?? "").trim();
  const chatId = chatParam === "" ? undefined : idValue(chatParam, "chat_id");
  const limit = Math.min(positiveInt(params.get("limit")) ?? DEFAULT_LIMIT, MAX_LIMIT);
  const beforeParam = (params.get("before") ?? "").trim();
  const runs = listInboxTriageRunPage(context.database, {
    chatId,
    status: (status || undefined) as InboxTriageRunStatus | undefined,
    annotated: annotatedParam === "" ? undefined : annotatedParam === "1",
    beforeId: beforeParam === "" ? undefined : idValue(beforeParam, "before"),
    limit: limit + 1
  });
  const hasMore = runs.length > limit;
  const page = hasMore ? runs.slice(0, limit) : runs;
  const annotations = listInboxTriageAnnotationsByRuns(context.database, page.map((run) => run.id));
  const chats = new Map<number, InboxChatRecord | null>();
  return {
    items: page.map((run) => {
      if (!chats.has(run.inbox_chat_id)) chats.set(run.inbox_chat_id, getInboxChat(context.database, run.inbox_chat_id));
      return runSummary(run, chats.get(run.inbox_chat_id) ?? null, listInboxDecisionsByRun(context.database, run.id), annotations.get(run.id) ?? null);
    }),
    has_more: hasMore,
    next_before: hasMore ? page[page.length - 1]?.id ?? null : null
  };
}

function runDetail(context: PiInboxTriageDebugContext, request: Request): JsonObject {
  const run = requireRun(context.database, request);
  const chat = getInboxChat(context.database, run.inbox_chat_id);
  const decisions = listInboxDecisionsByRun(context.database, run.id);
  const annotation = getInboxTriageAnnotation(context.database, run.id);
  return {
    run: { ...runSummary(run, chat, decisions, annotation), prefilter: parseObject(run.prefilter_json) },
    input: inputView(context.database, run),
    output: outputView(run),
    decisions: decisions.map(decisionView)
  };
}

function exportLabels(db: RunnerDatabase): JsonObject {
  const annotations = listInboxTriageAnnotations(db);
  const externalIds = externalIdMap(db, annotations.flatMap((annotation) => annotation.event_ids));
  return {
    schema: TRIAGE_LABELS_SCHEMA,
    // 与回放标注集（labels.jsonl 的 SegmentLabel）同形：一段一条，event_ids 为插件给的事件 id。
    labels: annotations.map((annotation) => ({
      segment_id: `run-${annotation.triage_run_id}`,
      conclusion: annotation.expected_conclusion,
      project: annotation.expected_project,
      note: annotation.note,
      event_ids: annotation.event_ids.map((id) => externalIds.get(id) || String(id)),
      predicted: annotation.predicted_conclusion,
      inbox_chat_id: annotation.inbox_chat_id,
      updated_at: annotation.updated_at
    }))
  };
}

// ---- 写 ----

async function putAnnotation(context: PiInboxTriageDebugContext, request: Request): Promise<Response> {
  const actor = requireUser(request);
  const run = requireRun(context.database, request);
  if (!ANNOTATABLE_STATUSES.has(run.status)) throw new HttpError(409, "这次分拣还没有结论，不能标注");
  const decisions = listInboxDecisionsByRun(context.database, run.id);
  const eventIds = [...new Set(decisions.flatMap((decision) => decision.event_ids))].sort((a, b) => a - b);
  if (eventIds.length === 0) throw new HttpError(409, "这次分拣没有覆盖任何消息，不能标注");
  const body = await objectBody(request);
  const expected = conclusionValue(body.expected_conclusion);
  const predicted = predictedConclusion(decisions);
  const project = projectValue(context.database, expected, body.expected_project);
  // 结论同为 triage_issue 时允许只纠正项目（TD-1 10.3 的"项目归属错误"）；项目也相同才算判断没错。
  if (expected === predicted && expected !== "triage_issue") throw new HttpError(400, "期望结论与玄武的判断相同；判断没错不用标注");
  if (expected === predicted && predictedProjects(decisions).includes(project)) {
    throw new HttpError(400, "期望项目与玄武的判断相同；判断没错不用标注");
  }
  const note = noteValue(body.note);
  const before = getInboxTriageAnnotation(context.database, run.id);
  const saved = context.database.transaction(() => {
    const record = upsertInboxTriageAnnotation(context.database, {
      triage_run_id: run.id, inbox_chat_id: run.inbox_chat_id, expected_conclusion: expected, expected_project: project,
      note, predicted_conclusion: predicted, event_ids: eventIds, actor
    }, clock(context));
    audit(context.database, actor, "inbox.triage_annotated", run, {
      predicted, expected, expected_project: project, note_length: note.length,
      before: before ? { expected: before.expected_conclusion, expected_project: before.expected_project } : null
    }, request);
    return record;
  }).immediate();
  return json({ annotation: annotationView(saved) }, { status: before ? 200 : 201 });
}

function removeAnnotation(context: PiInboxTriageDebugContext, request: Request): Response {
  const actor = requireUser(request);
  const run = requireRun(context.database, request);
  const before = getInboxTriageAnnotation(context.database, run.id);
  if (!before) return json({ removed: false });
  context.database.transaction(() => {
    deleteInboxTriageAnnotation(context.database, run.id);
    audit(context.database, actor, "inbox.triage_annotation_removed", run, {
      expected: before.expected_conclusion, expected_project: before.expected_project
    }, request);
  }).immediate();
  return json({ removed: true });
}

// ---- 视图 ----

function runSummary(run: InboxTriageRunRecord, chat: InboxChatRecord | null, decisions: InboxDecisionRecord[], annotation: InboxTriageAnnotationRecord | null): JsonObject {
  return {
    id: run.id,
    chat: chat ? { id: chat.id, label: chat.label, chat_key: chat.chat_key, source: chat.source, chat_type: chat.chat_type } : { id: run.inbox_chat_id },
    trigger: run.trigger,
    status: run.status,
    model: run.model,
    prompt_version: run.prompt_version,
    input_tokens: run.input_tokens,
    output_tokens: run.output_tokens,
    error: redactAuditText(run.error),
    conclusions: decisions.map((decision) => decision.conclusion),
    predicted: predictedConclusion(decisions),
    predicted_projects: predictedProjects(decisions),
    message_count: new Set(decisions.flatMap((decision) => decision.event_ids)).size,
    annotatable: ANNOTATABLE_STATUSES.has(run.status) && decisions.some((decision) => decision.event_ids.length > 0),
    annotation: annotation ? annotationView(annotation) : null,
    created_at: run.created_at,
    updated_at: run.updated_at
  };
}

/** 分拣输入：上下文快照（TD-1 6.1）。快照里只存每条消息的前 200 字摘要。 */
function inputView(db: RunnerDatabase, run: InboxTriageRunRecord): JsonObject | null {
  const bundle = run.bundle_id > 0 ? getContextBundle(db, run.bundle_id) : null;
  if (!bundle) return null;
  const query = bundle.source_query;
  const triageRefs = new Set(Array.isArray(query.triage_refs) ? query.triage_refs.map(String) : []);
  return {
    bundle_id: bundle.id,
    window: bundle.window,
    token_budget: bundle.token_budget,
    tokens: objectOrNull(query.tokens),
    trimmed: objectOrNull(query.trimmed),
    memory_ids: Array.isArray(query.memory_ids) ? query.memory_ids.map(String) : [],
    project: query.project ?? null,
    messages: bundle.context.map((item) => ({
      ref: item.source_ref,
      event_id: item.event_ref,
      actor: item.actor,
      occurred_at: item.occurred_at,
      summary: item.summary,
      to_triage: triageRefs.has(item.source_ref)
    }))
  };
}

/** 分拣输出与校验：模型原始输出（已脱敏）、引擎校验说明（TD-1 7.2）、schema 失败时的原始预览。 */
function outputView(run: InboxTriageRunRecord): JsonObject {
  const parsed = parseObject(run.output_json);
  return {
    model_output: parsed.output ?? null,
    notes: Array.isArray(parsed.notes) ? parsed.notes.map(String) : [],
    raw: Array.isArray(parsed.raw) ? parsed.raw : [],
    validation: run.status === "invalid" ? "invalid" : run.status === "skipped" ? "skipped" : run.status === "applied" ? "passed" : run.status
  };
}

function decisionView(decision: InboxDecisionRecord): JsonObject {
  return {
    id: decision.id, conclusion: decision.conclusion, reason: decision.reason, purpose: decision.purpose,
    event_ids: decision.event_ids, project_id: decision.project_id, proposal_id: decision.proposal_id,
    attention_item_id: decision.attention_item_id, memory_ids: decision.memory_ids, status: decision.status
  };
}

function annotationView(annotation: InboxTriageAnnotationRecord): JsonObject {
  return {
    expected_conclusion: annotation.expected_conclusion,
    expected_project: annotation.expected_project,
    note: annotation.note,
    predicted_conclusion: annotation.predicted_conclusion,
    event_ids: annotation.event_ids,
    actor: annotation.actor,
    created_at: annotation.created_at,
    updated_at: annotation.updated_at
  };
}

// ---- 校验 ----

/** TD-1 10.3：一段的预测取覆盖它的结论里最强的一个。 */
function predictedConclusion(decisions: InboxDecisionRecord[]): string {
  const present = new Set(decisions.map((decision) => decision.conclusion));
  return PREDICTION_PRIORITY.find((conclusion) => present.has(conclusion)) ?? "";
}

/** 玄武给 triage_issue 结论选的项目（未归属时为空串），去重。 */
function predictedProjects(decisions: InboxDecisionRecord[]): string[] {
  return [...new Set(decisions.filter((decision) => decision.conclusion === "triage_issue").map((decision) => decision.project_id))];
}

function conclusionValue(value: unknown): AnnotationConclusion {
  if (typeof value !== "string" || !ANNOTATION_CONCLUSIONS.includes(value as AnnotationConclusion)) {
    throw new HttpError(400, `expected_conclusion 必须是 ${ANNOTATION_CONCLUSIONS.join(" / ")} 之一`);
  }
  return value as AnnotationConclusion;
}

/** 项目只对 triage_issue 有意义（TD-1 10.2），且必须是已存在的项目。 */
function projectValue(db: RunnerDatabase, expected: AnnotationConclusion, value: unknown): string {
  if (value !== undefined && value !== null && typeof value !== "string") throw new HttpError(400, "expected_project 必须是字符串");
  const id = typeof value === "string" ? value.trim() : "";
  if (expected !== "triage_issue") {
    if (id !== "") throw new HttpError(400, "只有期望结论是 triage_issue 时才填项目");
    return "";
  }
  if (id === "") throw new HttpError(400, "期望结论是 triage_issue 时需要选择项目");
  if (!getProject(db, id)) throw new HttpError(400, `project "${id}" 不存在`);
  return id;
}

function noteValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new HttpError(400, "note 必须是字符串");
  const note = value.trim();
  if (note.length > ANNOTATION_NOTE_MAX_CHARS) throw new HttpError(400, `备注不能超过 ${ANNOTATION_NOTE_MAX_CHARS} 字`);
  return note;
}

// ---- 工具 ----

function requireUser(request: Request): string {
  if (cleanString(request.headers.get("x-xuanwu-managed-execution")) === "1") {
    throw new HttpError(403, "托管执行者不能标注分拣结果");
  }
  return (cleanString(request.headers.get("x-runner-actor")) || "operator").slice(0, 80);
}

function requireRun(db: RunnerDatabase, request: Request): InboxTriageRunRecord {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const run = getInboxTriageRun(db, idValue(parts[parts.indexOf("triage-runs") + 1] ?? "", "triage run id"));
  if (!run) throw new HttpError(404, "triage run not found");
  return run;
}

function audit(db: RunnerDatabase, actor: string, eventType: string, run: InboxTriageRunRecord, payload: JsonObject, request: Request): void {
  createPiActionEvent(db, {
    action_id: `inbox-triage-run:${run.id}:${crypto.randomUUID()}`,
    actor,
    event_type: eventType,
    reason: (cleanString(request.headers.get("x-change-reason")) || eventType).slice(0, 200),
    payload_json: JSON.stringify({
      schema_version: "xw.inbox-audit.v1", source: "inbox_http", triage_run_id: run.id, chat_id: run.inbox_chat_id, ...payload
    }),
    result_json: JSON.stringify({ status: "applied" })
  });
}

function externalIdMap(db: RunnerDatabase, ids: number[]): Map<number, string> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = db.sqlite.query<{ id: number; external_id: string }, number[]>(
    `select id, external_id from external_events where id in (${unique.map(() => "?").join(", ")})`
  ).all(...unique);
  return new Map(rows.map((row) => [Number(row.id), String(row.external_id ?? "")]));
}

function parseObject(text: string): JsonObject {
  try {
    const value = JSON.parse(text || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
  } catch { return {}; }
}

function objectOrNull(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : null;
}

async function objectBody(request: Request): Promise<JsonObject> {
  const body = await parseJsonBody(request);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "请求体必须是 JSON 对象");
  return body as JsonObject;
}

function idValue(raw: string, name: string): number {
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) <= 0) throw new HttpError(400, `${name} 不合法`);
  return Number(raw);
}

function positiveInt(value: string | null): number | undefined {
  const text = value?.trim() ?? "";
  if (!/^\d+$/.test(text)) return undefined;
  const number = Number(text);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

function clock(context: PiInboxTriageDebugContext): Date {
  return context.now?.() ?? new Date();
}
