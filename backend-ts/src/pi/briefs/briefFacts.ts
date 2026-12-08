import { listAwaitingDevDeployment } from "../issues/devDeploymentFollowup.ts";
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
import { SKILL_CANDIDATE_ACTION, skillCandidateTitle } from "../../skills/business/skillCandidates.ts";
import { peopleUpdates, type BriefPersonUpdates } from "./briefPeople.ts";
import { listTodos } from "../inbox/todos.ts";
import { stalledWork } from "../backstop/stalledWork.ts";
import { listOwnSessionSummaries } from "../ownSessions/ownSessionStore.ts";
import { REMIND_AFTER_MS, untouchedMatters } from "../backstop/remind.ts";
import { parseObject as parse } from "../../util/json.ts";
import { bt } from "../../i18n/text.ts";

export type BriefKind = "morning" | "evening" | "manual";
const FIRST_WINDOW_MS = 24 * 60 * 60_000;
const LIST_MAX = 20;

export type BriefFacts = {
  kind: BriefKind;
  window_start: string;
  window_end: string;
  /** 等你决定：待批的动作与提案，带短号 */
  pending: Array<{ short_no: number; summary: string; action_ref?: string; skill_candidate?: { evidence_count: number } }>;
  commands_enabled?: boolean;
  /** 玄武找过你：攒着的 pi_user_notice */
  notices: Array<{ text: string; urgent: boolean; at: string; intent_id?: string }>;
  /** 你答应过 / 要做的：开着的待办（多来自分拣里你应下的事） */
  todos: Array<{ title: string; who: string; due_at: string }>;
  /** 可能忘了：出卡 2 小时以上、用户一直没动的事（晚报才列；已在「等你决定」里的不重复） */
  forgotten: Array<{ title: string; who: string; at: string }>;
  /** 做到一半停了超过一天的事（早报才列，一件只说一次） */
  stalled: Array<{ session_key: string; agent: string; project: string; title: string; remaining: string; who: string; at: string }>;
  /** 同事那边：窗口内从消息里记下的事，按人归纳 */
  people: BriefPersonUpdates[];
  /** 主 Pi 定为「进简报」的事项结果（v0.4.0 M1.2），正文由主 Pi 写好 */
  matter_updates?: Array<{ matter_id: number; text: string; at: string }>;
  /** 主人在对话里交代、还没结束的事（v0.4.0 M2.1 的 owner_chat 事项） */
  owner_matters?: Array<{ matter_id: number; title: string; status: string; asked: string }>;
  /** 别人答应、两天以上没动静的事；同一件 3 天内只提一次 */
  awaiting_deployment?: ReturnType<typeof listAwaitingDevDeployment>;
  waiting_on_others?: Array<{ matter_id: number; title: string; since: string }>;
  /** 以主人身份自动代发的事实告知（v0.4.0 M3.4），原文照抄 */
  fact_notices?: Array<{ to: string; text: string; at: string }>;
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
    /** 各插件未补齐的断档计数，便于在简报里指明具体来源与重试入口 */
    gap_plugins?: Array<{ id: string; count: number }>;
  };
};

export function briefWindowStart(db: RunnerDatabase, now: Date): string {
  const last = db.sqlite.query<{ created_at: string }, []>(
    "select created_at from pi_briefs where kind in ('morning','evening') order by created_at desc, id desc limit 1"
  ).get();
  const lastAt = last ? Date.parse(last.created_at) : NaN;
  return Number.isFinite(lastAt) && lastAt < now.getTime() ? new Date(lastAt).toISOString() : new Date(now.getTime() - FIRST_WINDOW_MS).toISOString();
}

export function collectBriefFacts(db: RunnerDatabase, input: { kind: BriefKind; now: Date; windowStart?: string; stalled?: ReadonlySet<string> }): BriefFacts {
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
    forgotten: input.kind === "morning" ? [] : forgottenFacts(db, input.now),
    stalled: input.kind === "morning" ? stalledFacts(db, input.now, input.stalled ?? new Set()) : [],
    people: peopleUpdates(db, windowStart, windowEnd),
    auto_done: autoDoneFacts(db, windowStart, windowEnd),
    failed: failedFacts(db, windowStart, windowEnd),
    inbox: inboxFacts(db, input.now),
    ...matterFacts(db, windowStart, windowEnd),
    owner_matters: ownerMatterFacts(db),
    waiting_on_others: waitingOnOthersFacts(db, input.now),
    awaiting_deployment: listAwaitingDevDeployment(db),
    fact_notices: factNoticeFacts(db, windowStart, windowEnd),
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
  return listPendingDecisions(db).filter(item => !claimed.has(item.ref)).slice(0, LIST_MAX).map(item => {
    const short_no = assignContactRef(db, item.ref, now).short_no;
    if (item.action_types.length !== 1 || item.action_types[0] !== SKILL_CANDIDATE_ACTION) return { short_no, summary: item.summary, action_ref: item.ref };
    // 候选技能不是等你拍板的事，简报单列「玄武想学」；依据条数来自候选记录。
    const payload = getActionProposal(db, item.id)?.actions[0]?.payload ?? {};
    const evidence_count = Array.isArray(payload.evidence) ? payload.evidence.length : 0;
    return { short_no, summary: skillCandidateTitle(payload, item.summary), action_ref: item.ref, skill_candidate: { evidence_count } };
  });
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

function forgottenFacts(db: RunnerDatabase, now: Date): BriefFacts["forgotten"] {
  return untouchedMatters(db, now).filter((item) => !item.ref.startsWith("proposal:") && now.getTime() - Date.parse(item.created_at) >= REMIND_AFTER_MS)
    .slice(0, 10).map((item) => ({ title: item.title, who: text(item.who, 40), at: item.created_at }));
}

const OWN_SESSION_WINDOW_MS = 48 * 60 * 60_000;

const agentName = (agent: string) => agent === "claude" ? "Claude" : agent === "codex" ? "Codex" : agent === "pi-coding-agent" ? "Pi" : agent === "antigravity" ? "Antigravity" : agent;
const projectName = (db: RunnerDatabase, id: string) => id && db.sqlite.query<{ name: string }, [string]>("select name from projects where id=?").get(id)?.name || "";

function stalledFacts(db: RunnerDatabase, now: Date, confirmed: ReadonlySet<string>): BriefFacts["stalled"] {
  return stalledWork(db, now, confirmed).map(({ project_id, ...item }) => ({
    ...item, agent: agentName(item.agent), project: projectName(db, project_id), title: text(item.title, 60), remaining: text(item.remaining, 80)
  }));
}

function ownSessionFacts(db: RunnerDatabase, now: Date): BriefFacts["own_sessions"] {
  const since = new Date(now.getTime() - OWN_SESSION_WINDOW_MS).toISOString();
  return listOwnSessionSummaries(db, { since, limit: 50 }).filter((row) => row.status === "blocked").slice(0, 10).map((row) => ({
    agent: agentName(row.agent),
    project: projectName(db, row.project_id) || row.cwd.split("/").filter(Boolean).pop() || "",
    headline: text(row.headline, 120),
    at: row.last_turn_at
  }));
}

const OWNER_MATTER_MAX = 8;
const WAITING_MAX = 5;
const WAITING_QUIET_MS = 2 * 86_400_000;
const WAITING_REPEAT_MS = 3 * 86_400_000;

/** 主人交代的事还开着的：标题、状态、主人原话开头。 */
function ownerMatterFacts(db: RunnerDatabase): NonNullable<BriefFacts["owner_matters"]> {
  return db.sqlite.query<{ id: number; title: string; status: string; asked: string | null }, []>(`
    select m.id, m.title, m.status,
      (select raw_quote from matter_intents i where i.matter_id = m.id and i.kind = 'original' order by i.id limit 1) as asked
    from matters m
    where m.origin_kind = 'owner_chat' and m.merged_into = 0 and m.status not in ('done', 'dropped')
    order by m.updated_at desc limit ${OWNER_MATTER_MAX}
  `).all().map((row) => ({ matter_id: row.id, title: text(row.title, 120), status: row.status, asked: text(row.asked ?? "", 120) }));
}

/** 等别人超过两天没动静的；最近 3 天的简报里提过的不再提。 */
function waitingOnOthersFacts(db: RunnerDatabase, now: Date): NonNullable<BriefFacts["waiting_on_others"]> {
  const quietBefore = new Date(now.getTime() - WAITING_QUIET_MS).toISOString();
  const recent = new Set<number>();
  for (const row of db.sqlite.query<{ facts_json: string }, [string]>("select facts_json from pi_briefs where created_at >= ?")
    .all(new Date(now.getTime() - WAITING_REPEAT_MS).toISOString())) {
    const list = parse(row.facts_json).waiting_on_others;
    if (Array.isArray(list)) for (const item of list) recent.add(Number((item as { matter_id?: unknown }).matter_id));
  }
  return db.sqlite.query<{ id: number; title: string; updated_at: string }, [string, string]>(`
    select id, title, updated_at from matters
    where status = 'waiting_others' and merged_into = 0
      and ((follow_up_after = '' and updated_at <= ?) or (follow_up_after <> '' and follow_up_after <= ?))
    order by updated_at asc limit 50
  `).all(quietBefore, now.toISOString()).filter((row) => !recent.has(row.id)).slice(0, WAITING_MAX)
    .map((row) => ({ matter_id: row.id, title: text(row.title, 120), since: row.updated_at }));
}

/** 窗口内自动代发的事实告知：发给谁、原文。 */
function factNoticeFacts(db: RunnerDatabase, from: string, to: string): NonNullable<BriefFacts["fact_notices"]> {
  return db.sqlite.query<{ payload_json: string; created_at: string; label: string | null }, [string, string]>(`
    select e.payload_json, e.created_at, c.label from matter_events e
    left join inbox_chats c on c.id = json_extract(e.payload_json, '$.inbox_chat_id')
    where e.kind = 'fact_notice_sent' and julianday(e.created_at) > julianday(?) and julianday(e.created_at) <= julianday(?)
    order by e.id asc limit ${LIST_MAX}
  `).all(from, to).map((row) => ({ to: text(row.label ?? "", 60), text: text(parse(row.payload_json).text, 300), at: row.created_at }))
    .filter((item) => item.text !== "");
}

/** 主 Pi 定为进简报的结果；这些事项挂着的 issue 不再在「完成」里重复一行 #id 标题。 */
function matterFacts(db: RunnerDatabase, from: string, to: string): Pick<BriefFacts, "matter_updates" | "engineering"> {
  const rows = db.sqlite.query<{ matter_id: number; payload_json: string; created_at: string }, [string, string]>(`
    select matter_id, payload_json, created_at from matter_events
    where kind = 'delivered' and json_extract(payload_json, '$.mode') = 'brief'
      and julianday(created_at) > julianday(?) and julianday(created_at) <= julianday(?)
    order by id asc limit ${LIST_MAX}
  `).all(from, to);
  const updates = rows.map((row) => ({ matter_id: row.matter_id, text: text(parse(row.payload_json).text, 300), at: row.created_at }))
    .filter((item) => item.text !== "");
  const engineering = engineeringFacts(db, from, to);
  if (updates.length === 0) return { matter_updates: [], engineering };
  const ids = [...new Set(updates.map((item) => item.matter_id))];
  const covered = new Set(db.sqlite.query<{ entity_id: string }, number[]>(
    `select entity_id from matter_links where entity_type = 'issue' and matter_id in (${ids.map(() => "?").join(",")})`
  ).all(...ids).map((row) => Number(row.entity_id)));
  return { matter_updates: updates, engineering: { ...engineering, completed: engineering.completed.filter((item) => !covered.has(item.id)) } };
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
    return { summary: detail ? bt("b.pi.briefs.briefFacts.1", { label, detail }) : label, at: row.created_at };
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
  `).all(from, to).map((row) => ({ summary: bt("b.pi.briefs.briefFacts.2", { source: row.source, text: text(row.content, 80) }), status: "unknown", at: row.updated_at }));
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
  const gapPlugins: Array<{ id: string; count: number }> = [];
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
      if (Array.isArray(list)) {
        const pluginGaps = list.filter((gap) => gap && typeof gap === "object" && ((gap as Record<string, unknown>).end === "" || (gap as Record<string, unknown>).abandoned === true)).length;
        if (pluginGaps > 0) {
          gaps += pluginGaps;
          gapPlugins.push({ id: plugin.id, count: pluginGaps });
        }
      }
    } catch { /* 坏数据不算断档 */ }
  }
  const priorGaps = previous?.facts.health?.open_gaps;
  return {
    unhealthy_plugins: unhealthy,
    open_gaps: gaps,
    gaps_new: gaps > 0 && (typeof priorGaps !== "number" || gaps > priorGaps),
    ...(gapPlugins.length > 0 ? { gap_plugins: gapPlugins } : {})
  };
}

/** 上一份早报 / 晚报的事实（判断异常是新出现还是一直在）。 */
function previousScheduledFacts(db: RunnerDatabase): { facts: Partial<BriefFacts>; window_end: string } | null {
  const row = db.sqlite.query<{ facts_json: string; window_end: string }, []>(
    "select facts_json, window_end from pi_briefs where kind in ('morning','evening') order by created_at desc, id desc limit 1"
  ).get();
  if (!row) return null;
  try { return { facts: JSON.parse(row.facts_json || "{}") as Partial<BriefFacts>, window_end: row.window_end }; } catch { return null; }
}

function text(value: unknown, max: number): string {
  const clean = redactSensitiveText(cleanString(value)).replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}
