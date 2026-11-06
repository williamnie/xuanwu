/**
 * TD-6 5.1：早晚报的事实。由引擎从数据库确定性地取，Pi 只负责把它写成几段话（第 8 节第 4 条）。
 * 时间窗为上一份简报到现在（首份为过去 24 小时）。所有外部来的文本都经 `redactSensitiveText` 并截断。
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
import { newMemoryFacts, type BriefMemory } from "./briefMemories.ts";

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
  /** Pi 找过你：攒着的 pi_user_notice */
  notices: Array<{ text: string; urgent: boolean; at: string; intent_id?: string }>;
  /** 自动做了：放权规则放行的动作 */
  auto_done: Array<{ summary: string; at: string }>;
  /** 没做成：失败的动作、结果未知的发送 */
  failed: Array<{ summary: string; status: string; at: string }>;
  inbox: {
    new_messages: number;
    conclusions: Record<string, number>;
    due_today: Array<{ title: string; due_at: string }>;
    failed_triage_runs: number;
  };
  engineering: {
    completed: Array<{ id: number; title: string }>;
    stuck: Array<{ id: number; title: string; status: string }>;
    /** 路由到联系我渠道、攒着的项目通知条数（简报替代项目通知日报时由简报告知） */
    held_project_notices: number;
    held_project_summaries?: Array<{ intent_id: string; summary: string }>;
  };
  health: {
    unhealthy_plugins: Array<{ id: string; state: string; reason: string }>;
    open_gaps: number;
  };
  /** pending_inferred：所有待确认的推断记忆；recent：窗口内新记住的（5.2"新记住的"） */
  memory: { pending_inferred: number; recent?: BriefMemory[] };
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
    auto_done: autoDoneFacts(db, windowStart, windowEnd),
    failed: failedFacts(db, windowStart, windowEnd),
    inbox: inboxFacts(db, windowStart, windowEnd, input.now),
    engineering: engineeringFacts(db, windowStart, windowEnd),
    health: healthFacts(db),
    memory: {
      pending_inferred: count(db, "select count(*) as n from pi_memory_items where authority='source_inferred' and disabled=0 and authorized_by=''"),
      recent: newMemoryFacts(db, windowStart, windowEnd)
    }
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

function inboxFacts(db: RunnerDatabase, from: string, to: string, now: Date): BriefFacts["inbox"] {
  const conclusions: Record<string, number> = {};
  for (const row of db.sqlite.query<{ conclusion: string; n: number }, [string, string]>(`
    select conclusion, count(*) as n from inbox_decisions
    where julianday(created_at) > julianday(?) and julianday(created_at) <= julianday(?) group by conclusion order by conclusion
  `).all(from, to)) conclusions[row.conclusion] = row.n;
  const schedule = readUserSchedule(db);
  const dayStart = todayAt(now, schedule.timezone, "00:00");
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60_000);
  return {
    new_messages: count(db, `select count(*) as n from external_events where inbox_chat_id>0 and is_self=0
      and julianday(received_at) > julianday(?) and julianday(received_at) <= julianday(?)`, from, to),
    conclusions,
    due_today: db.sqlite.query<{ title: string; due_at: string }, [string, string]>(`
      select title, due_at from pi_reminders where status='scheduled'
        and julianday(due_at) >= julianday(?) and julianday(due_at) < julianday(?) order by due_at asc limit ${LIST_MAX}
    `).all(dayStart.toISOString(), dayEnd.toISOString()).map((row) => ({ title: text(row.title, 120), due_at: row.due_at })),
    failed_triage_runs: count(db, `select count(*) as n from inbox_triage_runs where status='failed'
      and julianday(updated_at) > julianday(?) and julianday(updated_at) <= julianday(?)`, from, to)
  };
}

function engineeringFacts(db: RunnerDatabase, from: string, to: string): BriefFacts["engineering"] {
  const completed = db.sqlite.query<{ id: number; title: string }, [string, string]>(`
    select id, title from issues where status='done'
      and julianday(updated_at) > julianday(?) and julianday(updated_at) <= julianday(?) order by updated_at asc limit ${LIST_MAX}
  `).all(from, to).map((row) => ({ id: row.id, title: text(row.title, 120) }));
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
  return { completed, stuck, held_project_notices: held.length, held_project_summaries: held };
}

function healthFacts(db: RunnerDatabase): BriefFacts["health"] {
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
    if (state !== "" && state !== "healthy") unhealthy.push({ id: plugin.id, state, reason: text(reason, 160) });
    try {
      const list = JSON.parse(plugin.gap_json || "[]") as unknown;
      if (Array.isArray(list)) gaps += list.filter((gap) => gap && typeof gap === "object" && ((gap as Record<string, unknown>).end === "" || (gap as Record<string, unknown>).abandoned === true)).length;
    } catch { /* 坏数据不算断档 */ }
  }
  return { unhealthy_plugins: unhealthy, open_gaps: gaps };
}

/** 事实清单是否为空（没有任何值得一提的事）。 */
export function factsAreEmpty(facts: BriefFacts): boolean {
  return facts.pending.length === 0 && facts.notices.length === 0 && facts.auto_done.length === 0 && facts.failed.length === 0 &&
    facts.inbox.new_messages === 0 && facts.inbox.due_today.length === 0 && facts.inbox.failed_triage_runs === 0 &&
    facts.engineering.completed.length === 0 && facts.engineering.stuck.length === 0 && facts.engineering.held_project_notices === 0 &&
    facts.health.unhealthy_plugins.length === 0 && facts.health.open_gaps === 0 && facts.memory.pending_inferred === 0;
}

const CONCLUSION_LABELS: Record<string, string> = {
  ignore: "不用管", remember: "记住了", reply_draft: "拟了回复", todo: "待办", reminder: "提醒", triage_issue: "建任务"
};

/** 无模型或生成失败时直接发的事实清单；也作为生成的兜底正文。 */
export function formatFacts(facts: BriefFacts): string {
  const title = facts.kind === "morning" ? "早报" : facts.kind === "evening" ? "晚报" : "简报";
  if (factsAreEmpty(facts)) return `${title}：这段时间没有新的事。`;
  const sections: string[] = [`${title}（事实清单）`];
  if (facts.pending.length > 0) {
    sections.push([`等你决定（${facts.pending.length}）：`, ...facts.pending.map((item) => `#${item.short_no} ${item.summary}`),
      facts.commands_enabled === false ? "请到玄武网页的待你处理查看和决定。" : "回复「批准 编号」「驳回 编号」「已处理 编号」，或「批准 编号 以后自动」。"].join("\n"));
  }
  if (facts.notices.length > 0) sections.push([`Pi 找过你（${facts.notices.length}）：`, ...facts.notices.map((item) => `- ${item.urgent ? "[紧急] " : ""}${item.text}`)].join("\n"));
  if (facts.auto_done.length > 0) sections.push([`自动做了（${facts.auto_done.length}）：`, ...facts.auto_done.map((item) => `- ${item.summary}`)].join("\n"));
  if (facts.failed.length > 0) sections.push([`没做成（${facts.failed.length}）：`, ...facts.failed.map((item) => `- ${item.status === "unknown" ? "[结果未知] " : ""}${item.summary}`)].join("\n"));
  const inboxLines: string[] = [];
  if (facts.inbox.new_messages > 0) inboxLines.push(`- 新消息 ${facts.inbox.new_messages} 条`);
  const conclusions = Object.entries(facts.inbox.conclusions).filter(([, n]) => n > 0);
  if (conclusions.length > 0) inboxLines.push(`- 分拣：${conclusions.map(([key, n]) => `${CONCLUSION_LABELS[key] ?? key} ${n}`).join("，")}`);
  for (const item of facts.inbox.due_today) inboxLines.push(`- 今天到期：${item.title}（${item.due_at}）`);
  if (facts.inbox.failed_triage_runs > 0) inboxLines.push(`- 分拣失败 ${facts.inbox.failed_triage_runs} 次`);
  if (inboxLines.length > 0) sections.push(["Inbox：", ...inboxLines].join("\n"));
  const engineering: string[] = [];
  for (const item of facts.engineering.completed) engineering.push(`- 完成 #${item.id} ${item.title}`);
  for (const item of facts.engineering.stuck) engineering.push(`- 卡住 #${item.id} ${item.title}（${item.status}）`);
  if (facts.engineering.held_project_notices > 0) engineering.push(`- 攒着的项目通知 ${facts.engineering.held_project_notices} 条`);
  for (const item of facts.engineering.held_project_summaries ?? []) engineering.push(`- ${item.summary}`);
  if (engineering.length > 0) sections.push(["工程：", ...engineering].join("\n"));
  const health: string[] = facts.health.unhealthy_plugins.map((item) => `- 插件 ${item.id}：${item.state}${item.reason ? `（${item.reason}）` : ""}`);
  if (facts.health.open_gaps > 0) health.push(`- 可能漏收的断档 ${facts.health.open_gaps} 段`);
  if (health.length > 0) sections.push(["健康：", ...health].join("\n"));
  if (facts.memory.recent?.length) {
    sections.push(`新记住的（照抄编号；告诉用户可以回"都对"，或"记 2 不对"）：\n${facts.memory.recent.map((item, index) => `- 记 ${index + 1} · ${item.about ? `${item.about}：` : ""}${item.content}`).join("\n")}`);
  }
  if (facts.memory.pending_inferred > 0) sections.push(`记忆：${facts.memory.pending_inferred} 条推断记忆待确认`);
  return sections.join("\n\n");
}

function count(db: RunnerDatabase, sql: string, ...args: string[]): number {
  return db.sqlite.query<{ n: number }, string[]>(sql).get(...args)?.n ?? 0;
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
