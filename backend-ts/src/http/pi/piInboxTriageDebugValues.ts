/**
 * 分拣排查接口的请求解析与校验（从 piInboxTriageDebugApi.ts 拆出）。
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
import { cleanString, type JsonObject } from "../../util/values.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import type { PiInboxTriageDebugContext } from "./piInboxTriageDebugApi.ts";

/** 玄武给 triage_issue 结论选的项目（未归属时为空串），去重。 */
export function predictedProjects(decisions: InboxDecisionRecord[]): string[] {
  return [...new Set(decisions.filter((decision) => decision.conclusion === "triage_issue").map((decision) => decision.project_id))];
}

export function conclusionValue(value: unknown): AnnotationConclusion {
  if (typeof value !== "string" || !ANNOTATION_CONCLUSIONS.includes(value as AnnotationConclusion)) {
    throw new HttpError(400, `expected_conclusion 必须是 ${ANNOTATION_CONCLUSIONS.join(" / ")} 之一`);
  }
  return value as AnnotationConclusion;
}

/** 项目只对 triage_issue 有意义（TD-1 10.2），且必须是已存在的项目。 */
export function projectValue(db: RunnerDatabase, expected: AnnotationConclusion, value: unknown): string {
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

export function noteValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new HttpError(400, "note 必须是字符串");
  const note = value.trim();
  if (note.length > ANNOTATION_NOTE_MAX_CHARS) throw new HttpError(400, `备注不能超过 ${ANNOTATION_NOTE_MAX_CHARS} 字`);
  return note;
}

export function requireUser(request: Request): string {
  if (cleanString(request.headers.get("x-xuanwu-managed-execution")) === "1") {
    throw new HttpError(403, "托管执行者不能标注分拣结果");
  }
  return (cleanString(request.headers.get("x-runner-actor")) || "operator").slice(0, 80);
}

export function requireRun(db: RunnerDatabase, request: Request): InboxTriageRunRecord {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const run = getInboxTriageRun(db, idValue(parts[parts.indexOf("triage-runs") + 1] ?? "", "triage run id"));
  if (!run) throw new HttpError(404, "triage run not found");
  return run;
}

export function audit(db: RunnerDatabase, actor: string, eventType: string, run: InboxTriageRunRecord, payload: JsonObject, request: Request): void {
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

export function externalIdMap(db: RunnerDatabase, ids: number[]): Map<number, string> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = db.sqlite.query<{ id: number; external_id: string }, number[]>(
    `select id, external_id from external_events where id in (${unique.map(() => "?").join(", ")})`
  ).all(...unique);
  return new Map(rows.map((row) => [Number(row.id), String(row.external_id ?? "")]));
}

export function parseObject(text: string): JsonObject {
  try {
    const value = JSON.parse(text || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
  } catch { return {}; }
}

export function objectOrNull(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : null;
}

export async function objectBody(request: Request): Promise<JsonObject> {
  const body = await parseJsonBody(request);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "请求体必须是 JSON 对象");
  return body as JsonObject;
}

export function idValue(raw: string, name: string): number {
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) <= 0) throw new HttpError(400, `${name} 不合法`);
  return Number(raw);
}

export function positiveInt(value: string | null): number | undefined {
  const text = value?.trim() ?? "";
  if (!/^\d+$/.test(text)) return undefined;
  const number = Number(text);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

export function clock(context: PiInboxTriageDebugContext): Date {
  return context.now?.() ?? new Date();
}
