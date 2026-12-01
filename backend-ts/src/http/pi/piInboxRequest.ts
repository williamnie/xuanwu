/**
 * 消息页接口的请求解析与校验（从 piInboxApi.ts 拆出）。
 */
import type { PiInboxApiContext } from "./piInboxApi.ts";
import { dirname } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { getInboxChat, type InboxChatRecord } from "../../db/repositories/inbox/inboxChats.ts";
import { type InboxDecisionRecord } from "../../db/repositories/inbox/inboxDecisions.ts";
import { inboxTierOverride, type InboxTierOverride } from "../../db/repositories/inbox/inboxTypes.ts";
import { SEGMENT_MAX_MESSAGES } from "../../pi/inbox/inboxScheduler.ts";
import { TRIAGE_RULES_MAX_CHARS, type TriageRulesDocument } from "../../pi/inbox/triageRules.ts";
import { cleanString, type JsonObject } from "../../util/values.ts";
import { HttpError } from "../errors.ts";
import { cleanParam } from "../readApiRoutes.ts";
import { bt } from "../../i18n/text.ts";

export function rulesView(doc: TriageRulesDocument): JsonObject {
  return { content: doc.content, is_default: doc.isDefault, compiled: doc.compiled, hash: doc.hash, max_chars: TRIAGE_RULES_MAX_CHARS };
}

export function rulesAudit(doc: TriageRulesDocument): JsonObject {
  return { is_default: doc.isDefault, length: doc.content.length, hash: doc.hash };
}

/** 写操作只接受用户；托管执行者（模型驱动的 runner）不能改档位、绑项目、写规则。 */
export function requireUser(request: Request): string {
  if (cleanString(request.headers.get("x-xuanwu-managed-execution")) === "1") {
    throw new HttpError(403, bt("b.http.pi.piInboxRequest.1"));
  }
  return (cleanString(request.headers.get("x-runner-actor")) || "operator").slice(0, 80);
}

export function audit(db: RunnerDatabase, actor: string, eventType: string, subject: string, payload: JsonObject, request: Request): void {
  createPiActionEvent(db, {
    action_id: `${subject}:${crypto.randomUUID()}`,
    actor,
    event_type: eventType,
    reason: (cleanString(request.headers.get("x-change-reason")) || eventType).slice(0, 200),
    payload_json: JSON.stringify({ schema_version: "xw.inbox-audit.v1", source: "inbox_http", ...payload }),
    result_json: JSON.stringify({ status: "applied" })
  });
}

export function decisionSender(db: RunnerDatabase, decision: InboxDecisionRecord, requested: string): string {
  const placeholders = decision.event_ids.map(() => "?").join(", ");
  const senders = decision.event_ids.length === 0 ? [] : db.sqlite.query<{ sender_key: string }, number[]>(
    `select distinct sender_key from external_events where id in (${placeholders}) and is_self=0 and sender_key<>''`
  ).all(...decision.event_ids).map((row) => row.sender_key);
  if (requested !== "") {
    if (!senders.includes(requested)) throw new HttpError(400, bt("b.http.pi.piInboxRequest.2"));
    return requested;
  }
  if (senders.length === 1) return senders[0]!;
  if (senders.length === 0) throw new HttpError(400, bt("b.http.pi.piInboxRequest.3"));
  throw new HttpError(400, bt("b.http.pi.piInboxRequest.4"));
}

export function tierValue(value: unknown): InboxTierOverride {
  try { return inboxTierOverride(value === null ? "" : value); } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : bt("b.http.pi.piInboxRequest.5"));
  }
}

export function rejectProjectBinding(body: JsonObject): void {
  if (Object.hasOwn(body, "project_id") || Object.hasOwn(body, "project_binding")) {
    throw new HttpError(400, bt("b.http.pi.piInboxRequest.6"));
  }
}

export function recentValue(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new HttpError(400, bt("b.http.pi.piInboxRequest.7"));
  if (value > SEGMENT_MAX_MESSAGES) throw new HttpError(400, bt("b.http.pi.piInboxRequest.8", { SEGMENT_MAX_MESSAGES }));
  return value;
}

export function requireChat(context: PiInboxApiContext, request: Request): InboxChatRecord {
  return requireChatById(context, pathID(request, "chats"));
}

export function requireChatById(context: PiInboxApiContext, id: number): InboxChatRecord {
  const chat = getInboxChat(context.database, id);
  if (!chat) throw new HttpError(404, "inbox chat not found");
  return chat;
}

export function dataDir(context: PiInboxApiContext): string {
  return context.inboxDataDir ?? dirname(context.database.path);
}

export function clock(context: PiInboxApiContext): Date {
  return context.now?.() ?? new Date();
}

export async function optionalObjectBody(request: Request): Promise<JsonObject> {
  const text = await request.text();
  if (text.trim() === "") return {};
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new HttpError(400, "invalid json body"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, bt("b.http.pi.piInboxRequest.9"));
  return body as JsonObject;
}

export function pathID(request: Request, segment: string): number {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const raw = parts[parts.indexOf(segment) + 1] ?? "";
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) <= 0) throw new HttpError(400, bt("b.http.pi.piInboxRequest.10", { segment }));
  return Number(raw);
}

export function positiveInt(value: string | null): number | undefined {
  const text = cleanParam(value);
  if (!/^\d+$/.test(text)) return undefined;
  const number = Number(text);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}
