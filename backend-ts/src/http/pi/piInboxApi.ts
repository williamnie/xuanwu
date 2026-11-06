/**
 * TD-1 11.3：Inbox HTTP 接口（供 TD-5 页面）。
 *
 * - 读：会话列表、会话详情（消息与每条的结论）、某来源下的人、分拣规则；
 * - 写：改会话档位、绑定 / 解绑项目、立即分拣、改人的档位、编辑规则、一键追加闲聊规则。
 *
 * 写操作只接受用户：带 `x-xuanwu-managed-execution: 1` 的托管执行者一律 403（TD-1 13.3：模型不能绑定项目、
 * 不能改档位、不能写规则）。每次写入记一条 `pi_action_events` 审计（`event_type = inbox.<动作>`），
 * 会话变化经现有 SSE（`/api/events`）推 `inbox.chat_updated`。
 */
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

export type PiInboxApiContext = {
  database: RunnerDatabase;
  bus?: EventBus;
  /** 玄武数据目录（分拣规则在其下 `inbox/triage-rules.md`）；缺省取数据库所在目录 */
  inboxDataDir?: string;
  /** 插件默认档位（TD-2 manifest），用于列表上的生效档位；未提供时只按会话 / 人 / 系统默认解析 */
  inboxDefaultTiers?: (source: string) => PluginDefaultTiers | undefined;
  now?: () => Date;
};

type JsonObject = Record<string, unknown>;

export const INBOX_CHAT_UPDATED_EVENT = "inbox.chat_updated";
const DEFAULT_MESSAGE_LIMIT = 100;
const MAX_MESSAGE_LIMIT = 500;

export function registerPiInboxRoutes(router: Router, context: PiInboxApiContext): void {
  router.get("/api/pi/inbox/triage-settings", () => json({ enabled: autoTriageEnabled(context.database) }));
  router.put("/api/pi/inbox/triage-settings", request => putTriageSettings(context, request));
  router.get("/api/pi/inbox/chats", (request) => json(chatList(context, request)));
  router.get("/api/pi/inbox/chats/:id", (request) => json(chatDetail(context, request)));
  router.patch("/api/pi/inbox/chats/:id", (request) => patchChat(context, request));
  router.post("/api/pi/inbox/chats/:id/triage", (request) => triageNow(context, request));
  router.get("/api/pi/inbox/people", (request) => json(peopleList(context, request)));
  router.patch("/api/pi/inbox/people/:id", (request) => patchPerson(context, request));
  router.get("/api/pi/inbox/triage-rules", () => json(rulesView(readTriageRules(dataDir(context)))));
  router.put("/api/pi/inbox/triage-rules", (request) => putRules(context, request));
  router.post("/api/pi/inbox/decisions/:id/chitchat-rule", (request) => appendChitchatRule(context, request));
  // TD-5 第 7 节：处理记录 · 分拣调试（run 输入 / 输出 / 校验 / token 与标注）。
  registerPiInboxTriageDebugRoutes(router, { database: context.database, now: context.now });
}

/** 会话变化推给前端；ingest / 调度器侧也可复用。 */
export function publishInboxChatUpdated(bus: EventBus | undefined, chatId: number, reason: string): void {
  bus?.publish({ type: INBOX_CHAT_UPDATED_EVENT, payload: JSON.stringify({ chat_id: chatId, reason }), created_at: new Date().toISOString() });
}

// ---- 读 ----

function chatList(context: PiInboxApiContext, request: Request): JsonObject[] {
  const params = new URL(request.url).searchParams;
  const state = cleanParam(params.get("state"));
  if (state !== "" && !INBOX_CHAT_STATES.includes(state as InboxChatState)) throw new HttpError(400, "state 不合法");
  return listInboxChatSummaries(context.database, {
    source: cleanParam(params.get("source")) || undefined,
    state: (state || undefined) as InboxChatState | undefined,
    limit: positiveInt(params.get("limit"))
  }).map((chat) => chatView(context, chat));
}

function chatDetail(context: PiInboxApiContext, request: Request): JsonObject {
  const chat = requireChat(context, request);
  const params = new URL(request.url).searchParams;
  const limit = Math.min(positiveInt(params.get("limit")) ?? DEFAULT_MESSAGE_LIMIT, MAX_MESSAGE_LIMIT);
  const before = positiveInt(params.get("before"));
  const messages = listInboxChatMessages(context.database, chat.id, { beforeId: before, limit: limit + 1, newestFirst: true });
  const hasMore = messages.length > limit;
  const page = hasMore ? messages.slice(1) : messages;
  const decisions = listInboxDecisions(context.database, chat.id, 200);
  const byId = new Map(decisions.map((decision) => [decision.id, decision]));
  const attachments = eventAttachmentViews(context.database, page.map((message) => message.id));
  const summary = getInboxChatSummary(context.database, chat.id);
  const people = listInboxPeopleByKeys(context.database, chat.source, listInboxChatSenderKeys(context.database, chat.id));
  return {
    chat: chatView(context, summary ?? { ...chat, pending_count: 0, last_message: null }),
    people: people.map(personView),
    messages: page.map((message) => ({ ...messageView(message, byId.get(message.inbox_decision_id)), attachments: attachments.get(message.id) ?? [] })),
    has_more: hasMore,
    next_before: hasMore ? page[0]?.id ?? null : null,
    decisions: decisions.map(decisionView),
    triage_runs: listInboxTriageRuns(context.database, chat.id, 5).map(runView)
  };
}

// ---- 写 ----

async function patchChat(context: PiInboxApiContext, request: Request): Promise<Response> {
  const actor = requireUser(request);
  const chat = requireChat(context, request);
  const body = await objectBody(request);
  const hasTier = Object.hasOwn(body, "tier");
  const hasProject = Object.hasOwn(body, "project_id");
  if (!hasTier && !hasProject) throw new HttpError(400, "需要 tier 或 project_id");
  const tier = hasTier ? tierValue(body.tier) : undefined;
  const projectId = hasProject ? projectValue(context.database, body.project_id) : undefined;
  const now = clock(context);
  const changes: string[] = [];
  context.database.transaction(() => {
    if (tier !== undefined && tier !== chat.tier_override) {
      setInboxChatTier(context.database, chat.id, tier, now);
      audit(context.database, actor, "inbox.chat_tier_changed", `inbox-chat:${chat.id}`, {
        chat_id: chat.id, source: chat.source, before: chat.tier_override, after: tier
      }, request);
      changes.push("tier");
    }
    if (projectId !== undefined && (projectId !== chat.project_id || (projectId !== "" && chat.project_binding !== "user_bound"))) {
      setInboxChatProjectBinding(context.database, chat.id, projectId, now);
      audit(context.database, actor, projectId === "" ? "inbox.chat_project_unbound" : "inbox.chat_project_bound", `inbox-chat:${chat.id}`, {
        chat_id: chat.id, source: chat.source, before: { project_id: chat.project_id, binding: chat.project_binding },
        after: { project_id: projectId, binding: projectId === "" ? "none" : "user_bound" }
      }, request);
      changes.push("project");
    }
  }).immediate();
  if (changes.length > 0) publishInboxChatUpdated(context.bus, chat.id, changes.join(","));
  const saved = getInboxChatSummary(context.database, chat.id);
  if (!saved) throw new HttpError(404, "inbox chat not found");
  return json({
    changed: changes,
    // 档位不回溯（TD-1 3.2）：从非 triage 改成 triage 时提示前端提供「分拣最近 N 条」。
    tier_applies_to_future_only: changes.includes("tier") && tier === "triage",
    chat: chatView(context, saved)
  });
}

async function putTriageSettings(context: PiInboxApiContext, request: Request): Promise<Response> {
  const actor = requireUser(request);
  const { enabled } = await objectBody(request);
  if (typeof enabled !== "boolean") throw new HttpError(400, "enabled 必须是布尔值");
  const changed = context.database.transaction(() => {
    if (autoTriageEnabled(context.database) === enabled) return false;
    setAutoTriageEnabled(context.database, enabled, clock(context));
    audit(context.database, actor, "inbox.triage_settings_updated", "inbox.enabled", { enabled }, request);
    return true;
  }).immediate();
  if (changed) context.bus?.publish({ type: "inbox.triage_settings_updated", payload: JSON.stringify({ enabled }) });
  return json({ enabled });
}

async function triageNow(context: PiInboxApiContext, request: Request): Promise<Response> {
  const actor = requireUser(request);
  const chat = requireChat(context, request);
  const body = await optionalObjectBody(request);
  const recent = recentValue(body.recent);
  const now = clock(context);
  const outcome = context.database.transaction(() => {
    const reopened = recent > 0 ? reopenRecentInboxContextEvents(context.database, chat.id, recent) : 0;
    const result = requestInboxTriageNow(context.database, chat.id, now);
    if (result === "busy" && reopened > 0) throw new HttpError(409, "会话正在分拣，稍后再试");
    if (result === "scheduled") {
      audit(context.database, actor, "inbox.triage_requested", `inbox-chat:${chat.id}`, {
        chat_id: chat.id, source: chat.source, recent, reopened, previous_state: chat.state
      }, request);
    }
    return { result, reopened };
  }).immediate();
  if (outcome.result === "busy") throw new HttpError(409, "会话正在分拣，稍后再试");
  if (outcome.result === "not_found") throw new HttpError(404, "inbox chat not found");
  if (outcome.result === "scheduled") publishInboxChatUpdated(context.bus, chat.id, "triage_requested");
  return json({ result: outcome.result, reopened: outcome.reopened, chat_id: chat.id },
    { status: outcome.result === "scheduled" ? 202 : 200 });
}

function peopleList(context: PiInboxApiContext, request: Request): JsonObject[] {
  const params = new URL(request.url).searchParams;
  const source = cleanParam(params.get("source"));
  if (source === "") throw new HttpError(400, "需要 source");
  return listInboxPeople(context.database, source, positiveInt(params.get("limit"))).map(personView);
}

async function patchPerson(context: PiInboxApiContext, request: Request): Promise<Response> {
  const actor = requireUser(request);
  const person = getInboxPerson(context.database, pathID(request, "people"));
  if (!person) throw new HttpError(404, "inbox person not found");
  const body = await objectBody(request);
  if (!Object.hasOwn(body, "tier")) throw new HttpError(400, "需要 tier");
  const tier = tierValue(body.tier);
  if (tier === person.tier_override) return json({ changed: false, person: personView(person) });
  const saved = context.database.transaction(() => {
    const next = setInboxPersonTier(context.database, person.source, person.person_key, tier, clock(context));
    audit(context.database, actor, "inbox.person_tier_changed", `inbox-person:${person.id}`, {
      person_id: person.id, source: person.source, person_key: person.person_key, before: person.tier_override, after: tier
    }, request);
    return next;
  }).immediate();
  return json({ changed: true, tier_applies_to_future_only: true, person: personView(saved) });
}

async function putRules(context: PiInboxApiContext, request: Request): Promise<Response> {
  const actor = requireUser(request);
  const body = await objectBody(request);
  if (typeof body.content !== "string") throw new HttpError(400, "content 必须是字符串");
  let saved: { before: TriageRulesDocument; after: TriageRulesDocument };
  try {
    saved = saveTriageRules(dataDir(context), body.content);
  } catch (error) {
    if (error instanceof TriageRulesTooLongError) throw new HttpError(400, `分拣规则超过 ${TRIAGE_RULES_MAX_CHARS} 字`);
    throw error;
  }
  // 规则是用户写的文本，可能含个人信息：审计只记长度与哈希，不记原文。
  audit(context.database, actor, "inbox.triage_rules_updated", "inbox-triage-rules", {
    before: rulesAudit(saved.before), after: rulesAudit(saved.after)
  }, request);
  return json(rulesView(saved.after));
}

async function appendChitchatRule(context: PiInboxApiContext, request: Request): Promise<Response> {
  const actor = requireUser(request);
  const decision = getInboxDecision(context.database, pathID(request, "decisions"));
  if (!decision) throw new HttpError(404, "inbox decision not found");
  const chat = requireChatById(context, decision.inbox_chat_id);
  const body = await optionalObjectBody(request);
  const sender = decisionSender(context.database, decision, cleanString(body.sender_key));
  const person = findInboxPerson(context.database, chat.source, sender);
  const rule = chitchatRule({
    source: chat.source, chatLabel: chat.label, chatKey: chat.chat_key, sender, senderName: person?.display_name
  });
  const before = readTriageRules(dataDir(context));
  let appended: boolean;
  try {
    appended = appendTriageRule(dataDir(context), rule);
  } catch (error) {
    if (error instanceof TriageRulesTooLongError) throw new HttpError(400, `分拣规则超过 ${TRIAGE_RULES_MAX_CHARS} 字`);
    throw error;
  }
  const after = readTriageRules(dataDir(context));
  if (appended) {
    audit(context.database, actor, "inbox.chitchat_rule_appended", `inbox-decision:${decision.id}`, {
      decision_id: decision.id, chat_id: chat.id, source: chat.source, sender_key: sender,
      before: rulesAudit(before), after: rulesAudit(after)
    }, request);
  }
  return json({ appended, rule, rules: rulesView(after) }, { status: appended ? 201 : 200 });
}

// ---- 视图 ----

function chatView(context: PiInboxApiContext, chat: InboxChatSummary): JsonObject {
  const counterpart = chat.chat_type === "direct" ? latestCounterpartSenderKey(context.database, chat.id) : "";
  const person = counterpart ? findInboxPerson(context.database, chat.source, counterpart) : null;
  const resolved = resolveInboxTier({
    chatType: chat.chat_type, chatOverride: chat.tier_override, personOverride: person?.tier_override ?? "",
    systemAccount: isSystemAccountChat(chat.chat_type, chat.label, person?.display_name),
    pluginDefaults: context.inboxDefaultTiers?.(chat.source)
  });
  return {
    id: chat.id,
    source: chat.source,
    chat_key: chat.chat_key,
    thread_key: chat.thread_key,
    chat_type: chat.chat_type,
    label: chat.label,
    tier: { effective: resolved.tier, from: resolved.from, override: chat.tier_override },
    project_id: chat.project_id,
    project_binding: chat.project_binding,
    state: chat.state,
    manual_queued: Boolean(chat.manual_queued),
    pending_count: chat.pending_count,
    // 真正要你处理的事（待办、还没开始的工程活），列表角标只数这个（personal-agent-experience 10.3）
    open_items: openChatItems(context.database, chat.id).length,
    last_message: chat.last_message ? { ...chat.last_message, content: preview(chat.last_message.content) } : null,
    pending_since: chat.pending_since,
    last_event_at: chat.last_event_at,
    last_self_at: chat.last_self_at,
    due_at: chat.due_at,
    attempts: chat.attempts,
    last_error: redactAuditText(chat.last_error),
    created_at: chat.created_at,
    updated_at: chat.updated_at
  };
}

function messageView(message: InboxMessageRow, decision: InboxDecisionRecord | undefined): JsonObject {
  return {
    id: message.id,
    sender_key: message.sender_key,
    actor: message.actor,
    is_self: message.is_self,
    origin: message.origin,
    inbox_status: message.inbox_status,
    occurred_at: message.occurred_at,
    content: message.content,
    decision: decision ? { id: decision.id, conclusion: decision.conclusion, reason: decision.reason, status: decision.status } : null
  };
}

function decisionView(decision: InboxDecisionRecord): JsonObject {
  return {
    ...decision,
    links: {
      proposal: decision.proposal_id ? `/api/pi/action-proposals/${encodeURIComponent(decision.proposal_id)}` : null,
      attention_item: decision.attention_item_id > 0 ? `/api/pi/attention-inbox/items/${decision.attention_item_id}` : null,
      memories: decision.memory_ids.map((id) => `/api/pi/memory/${encodeURIComponent(id)}/history`),
      chitchat_rule: `/api/pi/inbox/decisions/${decision.id}/chitchat-rule`
    }
  };
}

function personView(person: InboxPersonRecord): JsonObject {
  return { id: person.id, source: person.source, person_key: person.person_key, display_name: person.display_name, tier_override: person.tier_override, updated_at: person.updated_at };
}

function runView(run: InboxTriageRunRecord): JsonObject {
  return {
    id: run.id, trigger: run.trigger, status: run.status, model: run.model, prompt_version: run.prompt_version,
    first_event_id: run.first_event_id, last_event_id: run.last_event_id, bundle_id: run.bundle_id,
    input_tokens: run.input_tokens, output_tokens: run.output_tokens, error: redactAuditText(run.error),
    created_at: run.created_at, updated_at: run.updated_at
  };
}

function rulesView(doc: TriageRulesDocument): JsonObject {
  return { content: doc.content, is_default: doc.isDefault, compiled: doc.compiled, hash: doc.hash, max_chars: TRIAGE_RULES_MAX_CHARS };
}

function rulesAudit(doc: TriageRulesDocument): JsonObject {
  return { is_default: doc.isDefault, length: doc.content.length, hash: doc.hash };
}

// ---- 工具 ----

/** 写操作只接受用户；托管执行者（模型驱动的 runner）不能改档位、绑项目、写规则。 */
function requireUser(request: Request): string {
  if (cleanString(request.headers.get("x-xuanwu-managed-execution")) === "1") {
    throw new HttpError(403, "托管执行者不能修改 Inbox 设置");
  }
  return (cleanString(request.headers.get("x-runner-actor")) || "operator").slice(0, 80);
}

function audit(db: RunnerDatabase, actor: string, eventType: string, subject: string, payload: JsonObject, request: Request): void {
  createPiActionEvent(db, {
    action_id: `${subject}:${crypto.randomUUID()}`,
    actor,
    event_type: eventType,
    reason: (cleanString(request.headers.get("x-change-reason")) || eventType).slice(0, 200),
    payload_json: JSON.stringify({ schema_version: "xw.inbox-audit.v1", source: "inbox_http", ...payload }),
    result_json: JSON.stringify({ status: "applied" })
  });
}

function decisionSender(db: RunnerDatabase, decision: InboxDecisionRecord, requested: string): string {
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

function tierValue(value: unknown): InboxTierOverride {
  try { return inboxTierOverride(value === null ? "" : value); } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : "tier 不合法");
  }
}

function projectValue(db: RunnerDatabase, value: unknown): string {
  if (value === null || value === "") return "";
  if (typeof value !== "string") throw new HttpError(400, "project_id 必须是字符串或 null");
  const id = value.trim();
  if (id === "") return "";
  if (!getProject(db, id)) throw new HttpError(400, `project "${id}" 不存在`);
  return id;
}

function recentValue(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new HttpError(400, "recent 必须是非负整数");
  if (value > SEGMENT_MAX_MESSAGES) throw new HttpError(400, `recent 不能超过 ${SEGMENT_MAX_MESSAGES}`);
  return value;
}

function requireChat(context: PiInboxApiContext, request: Request): InboxChatRecord {
  return requireChatById(context, pathID(request, "chats"));
}

function requireChatById(context: PiInboxApiContext, id: number): InboxChatRecord {
  const chat = getInboxChat(context.database, id);
  if (!chat) throw new HttpError(404, "inbox chat not found");
  return chat;
}

function dataDir(context: PiInboxApiContext): string {
  return context.inboxDataDir ?? dirname(context.database.path);
}

function clock(context: PiInboxApiContext): Date {
  return context.now?.() ?? new Date();
}

async function objectBody(request: Request): Promise<JsonObject> {
  const body = await parseJsonBody(request);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "请求体必须是 JSON 对象");
  return body as JsonObject;
}

async function optionalObjectBody(request: Request): Promise<JsonObject> {
  const text = await request.text();
  if (text.trim() === "") return {};
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new HttpError(400, "invalid json body"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "请求体必须是 JSON 对象");
  return body as JsonObject;
}

function pathID(request: Request, segment: string): number {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const raw = parts[parts.indexOf(segment) + 1] ?? "";
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) <= 0) throw new HttpError(400, `${segment} id 不合法`);
  return Number(raw);
}

function positiveInt(value: string | null): number | undefined {
  const text = cleanParam(value);
  if (!/^\d+$/.test(text)) return undefined;
  const number = Number(text);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

function cleanParam(value: string | null): string {
  return value?.trim() ?? "";
}

function preview(content: string): string {
  return content.length > 200 ? `${content.slice(0, 200)}…` : content;
}
