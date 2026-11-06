/**
 * 消息页接口的请求解析与校验（从 piInboxApi.ts 拆出）。
 */
import type { JsonObject, PiInboxApiContext } from "./piInboxApi.ts";
import { dirname } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import type { EventBus } from "../../events/bus.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { requestInboxTriageNow } from "../../db/repositories/inbox/inboxChatSchedule.ts";
import {
  getInboxChat, getInboxChatSummary, listInboxChatSummaries, setInboxChatProjectBinding, setInboxChatTier,
  type InboxChatRecord, type InboxChatSummary
} from "../../db/repositories/inbox/inboxChats.ts";
import { getInboxDecision, listInboxDecisions, type InboxDecisionRecord } from "../../db/repositories/inbox/inboxDecisions.ts";
import {
  latestCounterpartSenderKey, listInboxChatMessages, listInboxChatSenderKeys, reopenRecentInboxContextEvents,
  type InboxMessageRow
} from "../../db/repositories/inbox/inboxEvents.ts";
import {
  findInboxPerson, getInboxPerson, listInboxPeople, listInboxPeopleByKeys, setInboxPersonTier, type InboxPersonRecord
} from "../../db/repositories/inbox/inboxPeople.ts";
import { listInboxTriageRuns, type InboxTriageRunRecord } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import {
  INBOX_CHAT_STATES, inboxTierOverride, type InboxChatState, type InboxTierOverride
} from "../../db/repositories/inbox/inboxTypes.ts";
import { redactAuditText } from "../../db/repositories/pi/auditRedaction.ts";
import { resolveInboxTier, type PluginDefaultTiers } from "../../pi/inbox/inboxTier.ts";
import { isSystemAccountChat } from "../../pi/inbox/systemAccounts.ts";
import { openChatItems } from "../../pi/inbox/replyClose.ts";
import { eventAttachmentViews } from "../../pi/inbox/attachments.ts";
import { autoTriageEnabled, setAutoTriageEnabled } from "../../pi/inbox/triageSettings.ts";
import { SEGMENT_MAX_MESSAGES } from "../../pi/inbox/inboxScheduler.ts";
import {
  appendTriageRule, chitchatRule, readTriageRules, saveTriageRules, TRIAGE_RULES_MAX_CHARS, TriageRulesTooLongError,
  type TriageRulesDocument
} from "../../pi/inbox/triageRules.ts";
import { cleanString } from "../../util/values.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { registerPiInboxTriageDebugRoutes } from "./piInboxTriageDebugApi.ts";
import { chatView, messageView, decisionView, personView, runView } from "./piInboxViews.ts";

export function rulesView(doc: TriageRulesDocument): JsonObject {
  return { content: doc.content, is_default: doc.isDefault, compiled: doc.compiled, hash: doc.hash, max_chars: TRIAGE_RULES_MAX_CHARS };
}

export function rulesAudit(doc: TriageRulesDocument): JsonObject {
  return { is_default: doc.isDefault, length: doc.content.length, hash: doc.hash };
}

/** 写操作只接受用户；托管执行者（模型驱动的 runner）不能改档位、绑项目、写规则。 */
export function requireUser(request: Request): string {
  if (cleanString(request.headers.get("x-xuanwu-managed-execution")) === "1") {
    throw new HttpError(403, "托管执行者不能修改 Inbox 设置");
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
    if (!senders.includes(requested)) throw new HttpError(400, "sender_key 不在该结论覆盖的消息里");
    return requested;
  }
  if (senders.length === 1) return senders[0]!;
  if (senders.length === 0) throw new HttpError(400, "该结论没有可用的发送方");
  throw new HttpError(400, "该结论覆盖多个发送方，需要 sender_key");
}

export function tierValue(value: unknown): InboxTierOverride {
  try { return inboxTierOverride(value === null ? "" : value); } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : "tier 不合法");
  }
}

export function projectValue(db: RunnerDatabase, value: unknown): string {
  if (value === null || value === "") return "";
  if (typeof value !== "string") throw new HttpError(400, "project_id 必须是字符串或 null");
  const id = value.trim();
  if (id === "") return "";
  if (!getProject(db, id)) throw new HttpError(400, `project "${id}" 不存在`);
  return id;
}

export function recentValue(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new HttpError(400, "recent 必须是非负整数");
  if (value > SEGMENT_MAX_MESSAGES) throw new HttpError(400, `recent 不能超过 ${SEGMENT_MAX_MESSAGES}`);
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

export async function objectBody(request: Request): Promise<JsonObject> {
  const body = await parseJsonBody(request);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "请求体必须是 JSON 对象");
  return body as JsonObject;
}

export async function optionalObjectBody(request: Request): Promise<JsonObject> {
  const text = await request.text();
  if (text.trim() === "") return {};
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new HttpError(400, "invalid json body"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "请求体必须是 JSON 对象");
  return body as JsonObject;
}

export function pathID(request: Request, segment: string): number {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const raw = parts[parts.indexOf(segment) + 1] ?? "";
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) <= 0) throw new HttpError(400, `${segment} id 不合法`);
  return Number(raw);
}

export function positiveInt(value: string | null): number | undefined {
  const text = cleanParam(value);
  if (!/^\d+$/.test(text)) return undefined;
  const number = Number(text);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

export function cleanParam(value: string | null): string {
  return value?.trim() ?? "";
}
