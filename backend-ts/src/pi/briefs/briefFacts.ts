/**
 * TD-6 5.1：早晚报的事实。由引擎从数据库确定性地取，玄武只负责把它写成几段话（第 8 节第 4 条）。
 * 时间窗为上一份简报到现在（首份为过去 24 小时）。所有外部来的文本都经 `redactSensitiveText` 并截断。
 *
 * 早晚报同一个结构（2026-11-29 用户确认）：一句开头 → 等你的 → 同事那边 → 玄武在替你做的 → 需要注意。
 * 早报往前看（今天要做什么），晚报往回看（今天做了什么、明天接着什么）。分拣条数、断档段数这类运维数字不进简报；
 * 插件异常只在新出现或状态变化时讲清楚，持续中的只带一句"从哪天起"。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";
import { INBOX_AUTONOMY_AUTO_EXECUTED_EVENT } from "../actions/inboxAutonomy.ts";
import { assignContactRef } from "../contact/contactRefs.ts";
import { coveredContactIntentIDs, listHeldContactIntents } from "../contact/contactDelivery.ts";
import { actionLabel, listPendingDecisions } from "../contact/pendingDecisions.ts";
import { contactRoute, readContactSettings } from "../contact/contactSettings.ts";
import { listPiNotificationIntents } from "../../db/repositories/pi/notificationIntents.ts";
import type { PiNotificationIntent } from "../../db/repositories/pi/notificationIntents.ts";
import { getPiAction } from "../../db/repositories/pi/actions.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { notificationOwnsDelivery, notificationPayload, notificationSubjects } from "../../notifications/notificationSubjects.ts";
import { readUserSchedule, todayAt } from "../contact/userSchedule.ts";
import { parseDecisionRef } from "../contact/pendingDecisions.ts";
import { peopleUpdates, type BriefPersonUpdates } from "./briefPeople.ts";
import { listTodos } from "../inbox/todos.ts";
import { listOwnSessionSummaries } from "../ownSessions/ownSessionStore.ts";

export type BriefKind = "morning" | "evening" | "manual";
export const BRIEF_KINDS: readonly BriefKind[] = ["morning", "evening", "manual"];
const FIRST_WINDOW_MS = 24 * 60 * 60_000;
const LIST_MAX = 20;

export type BriefFacts = {
  kind: BriefKind;
  window_start: string;
  window_end: string;
  /** 等你决定：待批的动作与提案，带短号 */
  pending: Array<{ short_no: number; summary: string; action_ref?: string }>;
  commands_enabled?: boolean;
  /** 玄武找过你：攒着的 pi_user_notice */
  notices: Array<{ text: string; urgent: boolean; at: string; intent_id?: string }>;
  /** 你答应过 / 要做的：开着的待办（多来自分拣里你应下的事） */
  todos: Array<{ title: string; who: string; due_at: string }>;
  /** 同事那边：窗口内从消息里记下的事，按人归纳 */
  people: BriefPersonUpdates[];
  /** 自动做了：放权规则放行的动作 */
  auto_done: Array<{ summary: string; at: string }>;
  /** 没做成：失败的动作、结果未知的发送 */
  failed: Array<{ summary: string; status: string; at: string }>;
  /** 今天到期的提醒 */
  inbox: { due_today: Array<{ title: string; due_at: string }> };
  engineering: {
    completed: Array<{ id: number; title: string }>;
    running: Array<{ id: number; title: string }>;
    stuck: Array<{ id: number; title: string; status: string }>;
    /** 路由到联系我渠道、攒着的项目通知条数（简报替代项目通知日报时由简报告知） */
    held_project_notices: number;
    held_project_summaries?: Array<{ intent_id: string; summary: string }>;
  };
  /** 你自己开的 Codex / Claude 会话里停下来等你的（ADR-XW-0102） */
  own_sessions: Array<{ agent: string; project: string; headline: string; at: string }>;
  health: {
    /** since：这次异常从哪份简报起就在；is_new：上一份简报里还没有（或状态变了） */
    unhealthy_plugins: Array<{ id: string; state: string; reason: string; since: string; is_new: boolean }>;
    open_gaps: number;
    /** 断档比上一份简报多了 */
    gaps_new: boolean;
  };
};

export function briefWindowStart(db: RunnerDatabase, now: Date): string {
  const last = db.sqlite.query<{ created_at: string }, []>(
    "select created_at from pi_briefs where kind in ('morning','evening') order by created_at desc, id desc limit 1"
  ).get();
  const lastAt = last ? Date.parse(last.created_at) : NaN;
  return Number.isFinite(lastAt) && lastAt < now.getTime() ? new Date(lastAt).toISOString() : new Date(now.getTime() - FIRST_WINDOW_MS).toISOString();
}

export function collectBriefFacts(db: RunnerDatabase, input: { kind: BriefKind; now: Date; windowStart?: string }): BriefFacts {
  const windowEnd = input.now.toISOString();
  const windowStart = input.windowStart ?? briefWindowStart(db, input.now);
  return {
    kind: input.kind,
    window_start: windowStart,
    window_end: windowEnd,
    pending: pendingFacts(db, input.now),
    commands_enabled: Boolean(readContactSettings(db).user_id),
    notices: noticeFacts(db),
    todos: todoFacts(db, input.now),
    people: peopleUpdates(db, windowStart, windowEnd),
    auto_done: autoDoneFacts(db, windowStart, windowEnd),
    failed: failedFacts(db, windowStart, windowEnd),
    inbox: inboxFacts(db, input.now),
    engineering: engineeringFacts(db, windowStart, windowEnd),
    own_sessions: ownSessionFacts(db, input.now),
    health: healthFacts(db, windowEnd)
  };
}

function pendingFacts(db: RunnerDatabase, now: Date): BriefFacts["pending"] {
  const target = contactRoute(readContactSettings(db));
  const claimed = new Set<string>();
  if (target) for (const intent of listPiNotificationIntents(db)) {
    if (intent.target_channel !== target.channel || intent.target_chat_id !== target.chatID || !notificationOwnsDelivery(db, intent)) continue;
    // 尚未入队的汇总和能映射到真实待决事项的卡片可由简报接管；未知/已入队的投递不重讲。
    if (intent.kind === "pending_digest" && intent.state === "aggregated" && intent.sent_outbox_id === 0) continue;
    if (heldPendingCardSubjects(db, intent).length > 0) continue;
    for (const ref of notificationSubjects(intent.kind, notificationPayload(intent))) claimed.add(ref);
  }
  return listPendingDecisions(db).filter(item => !claimed.has(item.ref)).slice(0, LIST_MAX).map(item => ({
    short_no: assignContactRef(db, item.ref, now).short_no,
    summary: item.summary,
    action_ref: item.ref
  }));
}

/** 仅接管未投递且引用已知决策记录的卡片；无 action 映射的 needs-user 通知仍走工程通知段。 */
export function heldPendingCardSubjects(db: RunnerDatabase, intent: PiNotificationIntent): string[] {
  if (!["pi_action_pending", "pi_needs_user"].includes(intent.kind) || intent.state !== "aggregated" || intent.sent_outbox_id !== 0) return [];
  const subjects = notificationSubjects(intent.kind, notificationPayload(intent));
  return subjects.length > 0 && subjects.every(ref => {
    const parsed = parseDecisionRef(ref);
    if (!parsed) return false;
    return parsed.kind === "pi_action" ? Boolean(getPiAction(db, parsed.id)) : Boolean(getActionProposal(db, parsed.id));
  }) ? subjects : [];
}

function noticeFacts(db: RunnerDatabase): BriefFacts["notices"] {
  return listHeldContactIntents(db).filter((intent) => intent.kind === "pi_user_notice").slice(0, LIST_MAX).map((intent) => {
    const payload = parse(intent.payload_json);
    return { text: text(payload.content || intent.summary, 300), urgent: payload.urgent === true, at: intent.created_at, intent_id: intent.id };
  });
}

function todoFacts(db: RunnerDatabase, now: Date): BriefFacts["todos"] {
  return listTodos(db, { now }).open.slice(0, LIST_MAX).map((todo) => ({
    title: text(todo.title || todo.summary, 120), who: text(todo.chat?.label ?? "", 40), due_at: todo.due_at
  }));
}

const OWN_SESSION_WINDOW_MS = 48 * 60 * 60_000;

function ownSessionFacts(db: RunnerDatabase, now: Date): BriefFacts["own_sessions"] {
  const since = new Date(now.getTime() - OWN_SESSION_WINDOW_MS).toISOString();
  return listOwnSessionSummaries(db, { since, limit: 50 }).filter((row) => row.status === "blocked").slice(0, 10).map((row) => ({
    agent: row.agent === "claude" ? "Claude" : row.agent === "codex" ? "Codex" : row.agent,
    project: (row.project_id && db.sqlite.query<{ name: string }, [string]>("select name from projects where id=?").get(row.project_id)?.name) ||
      row.cwd.split("/").filter(Boolean).pop() || "",
    headline: text(row.headline, 120),
    at: row.last_turn_at
  }));
}

function autoDoneFacts(db: RunnerDatabase, from: string, to: string): BriefFacts["auto_done"] {
  return db.sqlite.query<{ action_id: string; payload_json: string; created_at: string }, [string, string, string]>(`
    select action_id, payload_json, created_at from pi_action_events
    where event_type=? and julianday(created_at) > julianday(?) and julianday(created_at) <= julianday(?)
    order by created_at asc limit ${LIST_MAX}
  `).all(INBOX_AUTONOMY_AUTO_EXECUTED_EVENT, from, to).map((row) => {
    const payload = parse(row.payload_json);
    const action = db.sqlite.query<{ rationale: string; action_type: string }, [string]>("select rationale, action_type from pi_actions where id=?").get(row.action_id);
    const label = actionLabel(cleanString(payload.action_type) || action?.action_type || "");
    const detail = text(action?.rationale ?? "", 120);
    return { summary: detail ? `${label}：${detail}` : label, at: row.created_at };
  });
}

function failedFacts(db: RunnerDatabase, from: string, to: string): BriefFacts["failed"] {
  const actions = db.sqlite.query<{ action_type: string; rationale: string; status: string; updated_at: string; issue_id: number }, [string, string]>(`
    select action_type, rationale, status, updated_at, issue_id from pi_actions
    where status='failed' and julianday(updated_at) > julianday(?) and julianday(updated_at) <= julianday(?)
    order by updated_at asc limit ${LIST_MAX}
  `).all(from, to).map((row) => ({
    summary: [row.issue_id > 0 ? `#${row.issue_id}` : "", actionLabel(row.action_type), text(row.rationale, 100)].filter(Boolean).join(" "),
    status: "failed",
    at: row.updated_at
  }));
  const unknownSends = db.sqlite.query<{ source: string; content: string; updated_at: string }, [string, string]>(`
    select source, content, updated_at from sync_outbox
    where status='unknown' and julianday(updated_at) > julianday(?) and julianday(updated_at) <= julianday(?)
    order by updated_at asc limit ${LIST_MAX}
  `).all(from, to).map((row) => ({ summary: `发往 ${row.source} 的消息：${text(row.content, 80)}`, status: "unknown", at: row.updated_at }));
  return [...actions, ...unknownSends].slice(0, LIST_MAX);
}

function inboxFacts(db: RunnerDatabase, now: Date): BriefFacts["inbox"] {
  const schedule = readUserSchedule(db);
  const dayStart = todayAt(now, schedule.timezone, "00:00");
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60_000);
  return {
    due_today: db.sqlite.query<{ title: string; due_at: string }, [string, string]>(`
      select title, due_at from pi_reminders where status='scheduled'
        and julianday(due_at) >= julianday(?) and julianday(due_at) < julianday(?) order by due_at asc limit ${LIST_MAX}
    `).all(dayStart.toISOString(), dayEnd.toISOString()).map((row) => ({ title: text(row.title, 120), due_at: row.due_at }))
  };
}

function engineeringFacts(db: RunnerDatabase, from: string, to: string): BriefFacts["engineering"] {
  const completed = db.sqlite.query<{ id: number; title: string }, [string, string]>(`
    select id, title from issues where status='done'
      and julianday(updated_at) > julianday(?) and julianday(updated_at) <= julianday(?) order by updated_at asc limit ${LIST_MAX}
  `).all(from, to).map((row) => ({ id: row.id, title: text(row.title, 120) }));
  const running = db.sqlite.query<{ id: number; title: string }, []>(`
    select id, title from issues where status='in_progress' order by updated_at desc limit ${LIST_MAX}
  `).all().map((row) => ({ id: row.id, title: text(row.title, 120) }));
  const stuck = db.sqlite.query<{ id: number; title: string; status: string }, []>(`
    select id, title, status from issues where status in ('needs_user','failed') order by updated_at desc limit ${LIST_MAX}
  `).all().map((row) => ({ id: row.id, title: text(row.title, 120), status: row.status }));
  const target = contactRoute(readContactSettings(db));
  const covered = coveredContactIntentIDs(db);
  const held = target ? listPiNotificationIntents(db, { state: "aggregated" }).filter(intent =>
    intent.target_channel === target.channel && intent.target_chat_id === target.chatID && intent.run_group_id === "" &&
    !["digest", "pi_user_notice", "pending_digest", "brief", "contact_test"].includes(intent.kind) && !covered.has(intent.id) &&
    // 卡片的可操作内容只在待决段呈现；超出待决段上限的成员留待下一份，不能以内部摘要结算。
    heldPendingCardSubjects(db, intent).length === 0
  ).slice(0, LIST_MAX).map(intent => ({ intent_id: intent.id, summary: text(intent.summary, 200) })) : [];
  return { completed, running, stuck, held_project_notices: held.length, held_project_summaries: held };
}

function healthFacts(db: RunnerDatabase, now: string): BriefFacts["health"] {
  const previous = previousScheduledFacts(db);
  const before = new Map((previous?.facts.health?.unhealthy_plugins ?? []).map((item) => [item.id, item]));
  const plugins = db.sqlite.query<{ id: string; health_json: string; gap_json: string }, []>(
    "select id, health_json, gap_json from source_plugins where enabled=1 order by id"
  ).all();
  const unhealthy: BriefFacts["health"]["unhealthy_plugins"] = [];
  let gaps = 0;
  for (const plugin of plugins) {
    const health = parse(plugin.health_json);
    const state = cleanString(health.state);
    // reason 为空时退回 last_error：简报里"降级，原因未提供"对用户没有任何帮助。
    const reason = cleanString(health.reason) || cleanString(health.last_error);
    if (state !== "" && state !== "healthy") {
      const prior = before.get(plugin.id);
      const ongoing = prior !== undefined && prior.state === state;
      unhealthy.push({ id: plugin.id, state, reason: text(reason, 160), since: ongoing ? prior.since || previous!.window_end : now, is_new: !ongoing });
    }
    try {
      const list = JSON.parse(plugin.gap_json || "[]") as unknown;
      if (Array.isArray(list)) gaps += list.filter((gap) => gap && typeof gap === "object" && ((gap as Record<string, unknown>).end === "" || (gap as Record<string, unknown>).abandoned === true)).length;
    } catch { /* 坏数据不算断档 */ }
  }
  const priorGaps = previous?.facts.health?.open_gaps;
  return { unhealthy_plugins: unhealthy, open_gaps: gaps, gaps_new: gaps > 0 && (typeof priorGaps !== "number" || gaps > priorGaps) };
}

/** 上一份早报 / 晚报的事实（判断异常是新出现还是一直在）。 */
function previousScheduledFacts(db: RunnerDatabase): { facts: Partial<BriefFacts>; window_end: string } | null {
  const row = db.sqlite.query<{ facts_json: string; window_end: string }, []>(
    "select facts_json, window_end from pi_briefs where kind in ('morning','evening') order by created_at desc, id desc limit 1"
  ).get();
  if (!row) return null;
  try { return { facts: JSON.parse(row.facts_json || "{}") as Partial<BriefFacts>, window_end: row.window_end }; } catch { return null; }
}

/** 有没有值得讲的健康变化：新出现 / 状态变化的插件异常，或断档变多了。 */
export function healthNews(facts: BriefFacts): boolean {
  return facts.health.unhealthy_plugins.some((item) => item.is_new) || facts.health.gaps_new;
}

/** 事实清单是否为空（没有任何值得一提的事）。持续中的插件异常不算新事。 */
export function factsAreEmpty(facts: BriefFacts): boolean {
  return facts.pending.length === 0 && facts.notices.length === 0 && facts.todos.length === 0 && facts.inbox.due_today.length === 0 &&
    facts.people.length === 0 && facts.auto_done.length === 0 && facts.failed.length === 0 &&
    facts.engineering.completed.length === 0 && facts.engineering.running.length === 0 && facts.engineering.stuck.length === 0 &&
    (facts.engineering.held_project_summaries ?? []).length === 0 && facts.own_sessions.length === 0 && !healthNews(facts);
}

export type BriefFormatOptions = { assistantName?: string; timeZone?: string };

export function briefTitle(kind: BriefKind): string {
  return kind === "morning" ? "早报" : kind === "evening" ? "晚报" : "简报";
}

/** 开头那一句：最该先看的那件事（确定性兜底；模型写正文时自己挑）。 */
function headline(facts: BriefFacts): string {
  const lead = facts.kind === "evening" ? "还等你的" : "今天先看";
  const urgent = facts.notices.find((item) => item.urgent);
  if (urgent) return `${lead}：${urgent.text}`;
  if (facts.pending.length > 0) return `${lead}：${facts.pending.length} 件事等你拍板。`;
  const todo = facts.todos.find((item) => item.due_at) ?? facts.todos[0];
  if (todo) return `${lead}：${todo.who ? `${todo.who} · ` : ""}${todo.title}`;
  if (facts.inbox.due_today[0]) return `${lead}：今天到期的提醒「${facts.inbox.due_today[0].title}」`;
  if (facts.engineering.stuck[0]) return `${lead}：#${facts.engineering.stuck[0].id} ${facts.engineering.stuck[0].title} 卡住了。`;
  if (facts.own_sessions[0]) return `${lead}：你的 ${facts.own_sessions[0].agent} 会话停下来等你。`;
  return facts.kind === "evening" ? "今天没有要你接着处理的事。" : "今天没有急事。";
}

/** 无模型或生成失败时直接发的事实清单；也作为生成的兜底正文。结构与模型正文一致。 */
export function formatFacts(facts: BriefFacts, options: BriefFormatOptions = {}): string {
  const title = briefTitle(facts.kind);
  if (factsAreEmpty(facts)) return `${title}：这段时间没有新的事。`;
  const name = options.assistantName || "玄武";
  const when = (iso: string, withDate = false) => clock(iso, options.timeZone, withDate);
  const sections: string[] = [`${title}：${headline(facts)}`];

  const waiting: string[] = [];
  if (facts.pending.length > 0) {
    waiting.push(`等你拍板（${facts.pending.length}）：`, ...facts.pending.map((item) => `#${item.short_no} ${item.summary}`),
      facts.commands_enabled === false ? `请到${name}网页的待你处理查看和决定。` : "回复「批准 编号」「驳回 编号」「已处理 编号」，或「批准 编号 以后自动」。");
  }
  if (facts.notices.length > 0) waiting.push(`${name}找过你：`, ...facts.notices.map((item) => `- ${item.urgent ? "[紧急] " : ""}${item.text}`));
  if (facts.todos.length > 0) {
    waiting.push(`你答应过 / 要做的（${facts.todos.length}）：`, ...facts.todos.map((item) =>
      `- ${item.who ? `${item.who} · ` : ""}${item.title}${item.due_at ? `（${when(item.due_at, true)} 前）` : ""}`));
  }
  if (facts.inbox.due_today.length > 0) waiting.push("今天到期的提醒：", ...facts.inbox.due_today.map((item) => `- ${when(item.due_at)} ${item.title}`));
  if (waiting.length > 0) sections.push([facts.kind === "evening" ? "还等你的：" : "今天等你的：", ...waiting].join("\n"));

  if (facts.people.length > 0) {
    sections.push(["同事那边：", ...facts.people.map((item) => `- ${item.who}：${item.updates.join("；")}`)].join("\n"));
  }

  const doing: string[] = [];
  for (const item of facts.engineering.completed) doing.push(`- 完成 #${item.id} ${item.title}`);
  for (const item of facts.engineering.running) doing.push(`- 进行中 #${item.id} ${item.title}`);
  for (const item of facts.engineering.stuck) doing.push(`- 卡住 #${item.id} ${item.title}（${item.status === "needs_user" ? "等你" : "失败"}）`);
  for (const item of facts.auto_done) doing.push(`- 自动做了：${item.summary}`);
  for (const item of facts.failed) doing.push(`- 没做成${item.status === "unknown" ? "（结果未知）" : ""}：${item.summary}`);
  for (const item of facts.engineering.held_project_summaries ?? []) doing.push(`- ${item.summary}`);
  for (const item of facts.own_sessions) doing.push(`- 你的 ${item.agent} 会话${item.project ? `（${item.project}）` : ""}停下来等你：${item.headline}`);
  if (doing.length > 0) sections.push([`${name}在替你做的：`, ...doing].join("\n"));

  const attention: string[] = [];
  for (const item of facts.health.unhealthy_plugins) {
    const state = PLUGIN_STATE_LABELS[item.state] ?? item.state;
    attention.push(item.is_new
      ? `- 插件 ${item.id}：${state}${item.reason ? `（${item.reason}）` : ""}`
      : `- 插件 ${item.id} 从 ${when(item.since, true)} 起一直${state}，还没恢复`);
  }
  if (facts.health.gaps_new) attention.push(`- 消息可能有漏收（${facts.health.open_gaps} 段断档）`);
  if (attention.length > 0) sections.push(["需要注意：", ...attention].join("\n"));
  return sections.join("\n\n");
}

const PLUGIN_STATE_LABELS: Record<string, string> = { degraded: "降级", unhealthy: "异常", failed: "故障", stopped: "停了", offline: "离线" };

function clock(iso: string, timeZone: string | undefined, withDate: boolean): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone, hour12: false, hour: "2-digit", minute: "2-digit", ...(withDate ? { month: "numeric", day: "numeric" } : {})
    }).format(at);
  } catch {
    return iso;
  }
}

function parse(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value || "{}") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}

function text(value: unknown, max: number): string {
  const clean = redactSensitiveText(cleanString(value)).replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}
