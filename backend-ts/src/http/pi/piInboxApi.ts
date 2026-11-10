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
import { archiveInboxBacklogBefore, requestInboxTriageNow } from "../../db/repositories/inbox/inboxChatSchedule.ts";
import { zonedDayStart } from "../../pi/actions/inboxAutonomySettings.ts";
import { readUserTimeZone } from "../../pi/contact/userSchedule.ts";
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
import { registerPiInboxBindingSuggestionRoutes } from "./piInboxBindingSuggestionApi.ts";
import { chatView, messageView, decisionView, personView, runView } from "./piInboxViews.ts";
import { rulesView, rulesAudit, requireUser, audit, decisionSender, tierValue, projectValue, recentValue, requireChat, requireChatById, dataDir, clock, objectBody, optionalObjectBody, pathID, positiveInt, cleanParam } from "./piInboxRequest.ts";

export type PiInboxApiContext = {
  database: RunnerDatabase;
  bus?: EventBus;
  /** 玄武数据目录（分拣规则在其下 `inbox/triage-rules.md`）；缺省取数据库所在目录 */
  inboxDataDir?: string;
  /** 插件默认档位（TD-2 manifest），用于列表上的生效档位；未提供时只按会话 / 人 / 系统默认解析 */
  inboxDefaultTiers?: (source: string) => PluginDefaultTiers | undefined;
  now?: () => Date;
};

export type JsonObject = Record<string, unknown>;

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
  // TD-1 7.4 第 3 条：会话绑定项目提示的回应。
  registerPiInboxBindingSuggestionRoutes(router, context);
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
  const now = clock(context);
  const result = context.database.transaction(() => {
    if (autoTriageEnabled(context.database) === enabled) return { changed: false, archived: 0 };
    setAutoTriageEnabled(context.database, enabled, now);
    // 手动切到自动：今天之前积压的消息只当历史，不再补分拣。
    const archived = enabled
      ? archiveInboxBacklogBefore(context.database, zonedDayStart(now, readUserTimeZone(context.database).time_zone).toISOString(), now)
      : 0;
    audit(context.database, actor, "inbox.triage_settings_updated", "inbox.enabled", { enabled, archived_chats: archived }, request);
    return { changed: true, archived };
  }).immediate();
  if (result.changed) context.bus?.publish({ type: "inbox.triage_settings_updated", payload: JSON.stringify({ enabled }) });
  return json(enabled && result.changed ? { enabled, archived_chats: result.archived } : { enabled });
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

// ---- 工具 ----
