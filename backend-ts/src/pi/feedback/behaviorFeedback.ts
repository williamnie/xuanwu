/**
 * v0.4.0 M2.4：行为反馈三分法（核心记录 + 类别 1「玄武慢了」+ 类别 2「弱参考忽略」+ 汇总）。
 * 类别 3（显式改稿/纠正沉淀记忆）在 behaviorFeedbackMemory.ts 中实现并由本文件统一重导出。
 */
import { createHash } from "node:crypto";
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { listActionProposals, type ActionProposalRecord } from "../../db/repositories/pi/actionProposals.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";
import { ownWorkOn, proposalMatter, repliedSince, type OpenMatter } from "../backstop/openMatters.ts";
import { recordBrainEvent } from "../brain/brainLedger.ts";
import { repliesToSomeoneElse } from "../inbox/selfReplyAddressee.ts";
import { appendMatterEvent, clearDraftStale, matterForEntity } from "../matters/matterStore.ts";

export {
  recordCardRevisionPreference,
  recordDraftEditPreference,
  recordProposalCorrectionPreference
} from "./behaviorFeedbackMemory.ts";

export type BehaviorFeedbackCategory = "handled_elsewhere" | "silent_ignore" | "explicit_preference";
export type BehaviorFeedbackSignalKind =
  | "self_reply_draft"
  | "self_reply_closed"
  | "own_session_done"
  | "user_handled"
  | "discard_after_self_reply"
  | "discard_without_followup"
  | "untouched_timeout"
  | "draft_edited"
  | "card_revised"
  | "proposal_corrected"
  | "fact_notice_corrected";

export const FEEDBACK_WEIGHT: Record<BehaviorFeedbackCategory, number> = {
  handled_elsewhere: 0,
  silent_ignore: 0.2,
  explicit_preference: 1
};

export const SILENT_IGNORE_AFTER_MS = 72 * 3_600_000;
const SILENT_IGNORE_MAX_AGE_MS = 14 * 86_400_000;
export const DISCARD_SELF_REPLY_WINDOW_MS = 30 * 60_000;

export type BehaviorFeedbackRecord = {
  id: number;
  category: BehaviorFeedbackCategory;
  signal_kind: BehaviorFeedbackSignalKind;
  subject_ref: string;
  inbox_chat_id: number;
  project_id: string;
  actor: string;
  weight: number;
  xuanwu_slow: number;
  lag_ms: number | null;
  summary: string;
  detail_json: string;
  memory_id: string;
  dedupe_key: string;
  created_at: string;
};

export type BehaviorFeedbackSummary = {
  handled_elsewhere: { count: number; xuanwu_slow_count: number; avg_lag_ms: number | null };
  silent_ignore: { count: number; total_weight: number };
  explicit_preference: { count: number; memory_written_count: number; total_weight: number };
};

export type SelfReplyMatch = { event_id: number; content: string; occurred_at: string };

/** 写入一条幂等行为反馈记录；dedupe_key 冲突时静默跳过并返回 null。 */
export function recordBehaviorFeedback(db: RunnerDatabase, input: {
  category: BehaviorFeedbackCategory;
  signalKind: BehaviorFeedbackSignalKind;
  subjectRef: string;
  inboxChatId?: number;
  projectId?: string;
  actor?: string;
  xuanwuSlow?: boolean;
  lagMs?: number | null;
  summary?: string;
  detail?: Record<string, unknown>;
  memoryId?: string;
  dedupeKey: string;
  now?: Date;
}): BehaviorFeedbackRecord | null {
  const nowIso = (input.now ?? new Date()).toISOString();
  const weight = FEEDBACK_WEIGHT[input.category];
  const xuanwuSlow = input.xuanwuSlow ? 1 : 0;
  const lagMs = typeof input.lagMs === "number" && Number.isFinite(input.lagMs) ? Math.round(input.lagMs) : null;
  const summary = clipFeedbackText(input.summary ?? "", 240);
  const detailJson = redactSensitiveText(JSON.stringify(input.detail ?? {})).slice(0, 2000);
  const inserted = db.sqlite.run(
    `insert or ignore into pi_behavior_feedback
      (category, signal_kind, subject_ref, inbox_chat_id, project_id, actor, weight, xuanwu_slow, lag_ms, summary, detail_json, memory_id, dedupe_key, created_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.category,
      input.signalKind,
      cleanString(input.subjectRef),
      Math.max(0, Math.floor(input.inboxChatId ?? 0)),
      cleanString(input.projectId),
      cleanString(input.actor),
      weight,
      xuanwuSlow,
      lagMs,
      summary,
      detailJson,
      cleanString(input.memoryId),
      cleanString(input.dedupeKey),
      nowIso
    ]
  );
  if (inserted.changes === 0) return null;
  return db.sqlite.query<BehaviorFeedbackRecord, [string]>(
    "select * from pi_behavior_feedback where dedupe_key = ?"
  ).get(cleanString(input.dedupeKey)) ?? null;
}

/** 类别 1：小北已在别处处理 → 记为「玄武慢了」（weight=0），绝不当负反馈。 */
export function recordHandledElsewhere(db: RunnerDatabase, input: {
  signalKind: "self_reply_draft" | "self_reply_closed" | "own_session_done" | "user_handled" | "discard_after_self_reply";
  subjectRef: string;
  inboxChatId?: number;
  projectId?: string;
  actor?: string;
  itemCreatedAt?: string;
  actedAt?: string;
  summary?: string;
  detail?: Record<string, unknown>;
  now?: Date;
}): BehaviorFeedbackRecord | null {
  const now = input.now ?? new Date();
  const lagMs = computeLagMs(input.itemCreatedAt, input.actedAt ?? now.toISOString());
  const record = recordBehaviorFeedback(db, {
    category: "handled_elsewhere",
    signalKind: input.signalKind,
    subjectRef: input.subjectRef,
    inboxChatId: input.inboxChatId,
    projectId: input.projectId,
    actor: input.actor ?? "system",
    xuanwuSlow: true,
    lagMs,
    summary: input.summary || "小北已在别处处理（玄武慢了）",
    detail: input.detail,
    dedupeKey: `handled_elsewhere:${input.signalKind}:${input.subjectRef}`,
    now
  });
  if (record) {
    // 记入非 owner_decision 账本事件，供时效观测；绝不进入驳回/纠正学习流。
    recordBrainEvent(db, {
      origin: "inbox_triage",
      kind: "xuanwu_slow",
      subjectRef: input.subjectRef,
      projectId: input.projectId,
      title: clipFeedbackText(`玄武慢了：${input.summary || input.subjectRef}`, 120),
      detail: { signal_kind: input.signalKind, lag_ms: lagMs, inbox_chat_id: input.inboxChatId ?? 0 },
      now
    });
  }
  return record;
}

/** 检查草稿提案在来源消息之后（含丢弃后 30 分钟内）是否已有本人回复。群聊排除明显回复他人的消息。 */
export function findSelfReplyForProposal(
  db: RunnerDatabase,
  proposal: ActionProposalRecord,
  now = new Date()
): { chatId: number; reply: SelfReplyMatch | null } {
  const chatId = proposalChatId(proposal);
  if (chatId <= 0) return { chatId: 0, reply: null };
  const eventIds = extractEventIds(proposal.evidence_refs);
  const sinceIso = earliestSourceTime(db, eventIds) || proposal.created_at;
  const untilIso = new Date(now.getTime() + DISCARD_SELF_REPLY_WINDOW_MS).toISOString();
  const rows = db.sqlite.query<{ id: number; content: string; actor: string; occurred_at: string }, [number, string, string]>(
    `select id, content, actor, occurred_at from external_events
     where inbox_chat_id = ? and is_self = 1
       and julianday(occurred_at) > julianday(?) and julianday(occurred_at) <= julianday(?)
     order by occurred_at asc, id asc limit 12`
  ).all(chatId, sinceIso, untilIso);
  if (rows.length === 0) return { chatId, reply: null };
  const chat = getInboxChat(db, chatId);
  const senders = chat?.chat_type === "group" && eventIds.length > 0
    ? db.sqlite.query<{ actor: string }, number[]>(
      `select distinct actor from external_events where is_self = 0 and id in (${eventIds.map(() => "?").join(",")})`
    ).all(...eventIds).map((row) => row.actor)
    : [];
  const matched = chat?.chat_type === "group"
    ? rows.find((row) => !repliesToSomeoneElse(row, senders))
    : rows[0];
  return {
    chatId,
    reply: matched ? { event_id: matched.id, content: matched.content, occurred_at: matched.occurred_at } : null
  };
}

/** 同步清理 Matter 中因本人先回而作废的草稿 stale 标记，并留存事件（不改写 original_intent）。 */
export function syncMatterOnSelfReplyDraft(db: RunnerDatabase, proposalId: string, now = new Date()): void {
  const matterId = matterForEntity(db, "pi_action_proposal", proposalId);
  if (matterId === null) return;
  clearDraftStale(db, "pi_action_proposal", proposalId);
  appendMatterEvent(db, {
    matterId,
    kind: "handled_elsewhere",
    payload: { entity_type: "pi_action_proposal", entity_id: proposalId, reason: "self_reply_draft", xuanwu_slow: true },
    dedupeKey: `matter:handled_elsewhere:pi_action_proposal:${proposalId}`,
    now
  });
}

/** 类别 2：记录一次「真的没有后续的忽略」（弱参考，weight=0.2）。 */
export function recordSilentIgnore(db: RunnerDatabase, input: {
  signalKind: "discard_without_followup" | "untouched_timeout";
  subjectRef: string;
  inboxChatId?: number;
  projectId?: string;
  actor?: string;
  summary?: string;
  detail?: Record<string, unknown>;
  now?: Date;
}): BehaviorFeedbackRecord | null {
  return recordBehaviorFeedback(db, {
    category: "silent_ignore",
    signalKind: input.signalKind,
    subjectRef: input.subjectRef,
    inboxChatId: input.inboxChatId,
    projectId: input.projectId,
    actor: input.actor ?? "system",
    xuanwuSlow: false,
    summary: input.summary || "无后续跟进的忽略（弱参考）",
    detail: input.detail,
    dedupeKey: `silent_ignore:${input.signalKind}:${input.subjectRef}`,
    now: input.now
  });
}

/** 定时巡检（不调模型）：超过 72 小时无人处理且无回复/无自开会话的开放提案和待办，归档为弱参考忽略。 */
export function recordSilentIgnoreFeedback(db: RunnerDatabase, now = new Date()): number {
  const olderThanIso = new Date(now.getTime() - SILENT_IGNORE_AFTER_MS).toISOString();
  const minCreatedIso = new Date(now.getTime() - SILENT_IGNORE_MAX_AGE_MS).toISOString();
  let recorded = 0;

  const proposals = listActionProposals(db, { status: "proposed" }).filter((row) =>
    row.origin === "inbox" && row.created_at <= olderThanIso && row.created_at >= minCreatedIso
  );
  for (const proposal of proposals) {
    const matter = proposalMatter(db, proposal);
    if (matter.chat_id <= 0 || repliedSince(db, matter, now) || ownWorkOn(db, matter, now)) continue;
    const saved = recordSilentIgnore(db, {
      signalKind: "untouched_timeout",
      subjectRef: `proposal:${proposal.id}`,
      inboxChatId: matter.chat_id,
      summary: `超过 72 小时无跟进：${proposal.summary}`,
      detail: { created_at: proposal.created_at, action_types: proposal.actions.map((a) => a.type) },
      now
    });
    if (saved) recorded += 1;
  }

  const todos = db.sqlite.query<{ id: number; title: string; evidence_refs_json: string; chat_id: number; created_at: string }, [string, string]>(
    `select id, title, evidence_refs_json, coalesce(json_extract(schema_item_json, '$.inbox_chat_id'), 0) as chat_id, created_at
     from attention_inbox_items
     where kind = 'todo' and status = 'new' and json_valid(schema_item_json)
       and julianday(created_at) <= julianday(?) and julianday(created_at) >= julianday(?)`
  ).all(olderThanIso, minCreatedIso);
  for (const todo of todos) {
    if (todo.chat_id <= 0) continue;
    const openMatter: OpenMatter = {
      ref: `todo:${todo.id}`,
      title: todo.title,
      chat_id: todo.chat_id,
      who: getInboxChat(db, todo.chat_id)?.label || "",
      event_ids: extractEventIds(safeStringArray(todo.evidence_refs_json)),
      created_at: todo.created_at
    };
    if (repliedSince(db, openMatter, now) || ownWorkOn(db, openMatter, now)) continue;
    const saved = recordSilentIgnore(db, {
      signalKind: "untouched_timeout",
      subjectRef: `todo:${todo.id}`,
      inboxChatId: todo.chat_id,
      summary: `待办超过 72 小时无跟进：${todo.title}`,
      detail: { created_at: todo.created_at },
      now
    });
    if (saved) recorded += 1;
  }

  return recorded;
}

/** 只读汇总三类行为反馈，按权重区分强偏好 / 弱参考 / 玄武慢了。 */
export function summarizeBehaviorFeedback(
  db: RunnerDatabase,
  filter: { inboxChatId?: number; projectId?: string; days?: number; now?: Date } = {}
): BehaviorFeedbackSummary {
  const now = filter.now ?? new Date();
  const days = Math.max(1, Math.min(365, Math.floor(filter.days ?? 30)));
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const clauses = ["julianday(created_at) >= julianday(?)"];
  const args: Array<string | number> = [since];
  if (filter.inboxChatId && filter.inboxChatId > 0) {
    clauses.push("inbox_chat_id = ?");
    args.push(filter.inboxChatId);
  }
  if (filter.projectId?.trim()) {
    clauses.push("project_id = ?");
    args.push(filter.projectId.trim());
  }
  const rows = db.sqlite.query<{
    category: BehaviorFeedbackCategory;
    cnt: number;
    slow_cnt: number;
    avg_lag: number | null;
    total_weight: number;
    mem_cnt: number;
  }, Array<string | number>>(
    `select category, count(*) as cnt,
       sum(case when xuanwu_slow = 1 then 1 else 0 end) as slow_cnt,
       avg(case when lag_ms is not null then lag_ms end) as avg_lag,
       sum(weight) as total_weight,
       sum(case when memory_id <> '' then 1 else 0 end) as mem_cnt
     from pi_behavior_feedback where ${clauses.join(" and ")} group by category`
  ).all(...args);
  const byCategory = new Map(rows.map((row) => [row.category, row]));
  const handled = byCategory.get("handled_elsewhere");
  const ignored = byCategory.get("silent_ignore");
  const explicit = byCategory.get("explicit_preference");
  return {
    handled_elsewhere: {
      count: handled?.cnt ?? 0,
      xuanwu_slow_count: handled?.slow_cnt ?? 0,
      avg_lag_ms: handled?.avg_lag !== null && handled?.avg_lag !== undefined ? Math.round(handled.avg_lag) : null
    },
    silent_ignore: { count: ignored?.cnt ?? 0, total_weight: Number((ignored?.total_weight ?? 0).toFixed(2)) },
    explicit_preference: {
      count: explicit?.cnt ?? 0,
      memory_written_count: explicit?.mem_cnt ?? 0,
      total_weight: Number((explicit?.total_weight ?? 0).toFixed(2))
    }
  };
}

export function proposalChatId(proposal: ActionProposalRecord): number {
  for (const source of proposal.source_item_ids) {
    const match = /^inbox_chat:(\d+)$/.exec(source.trim());
    if (match) return Number(match[1]);
  }
  const payloadChat = Number(proposal.actions[0]?.payload?.inbox_chat_id ?? 0);
  return Number.isSafeInteger(payloadChat) && payloadChat > 0 ? payloadChat : 0;
}

export function proposalProjectId(proposal: ActionProposalRecord): string {
  const fromAction = cleanString(proposal.actions[0]?.payload?.project_id);
  if (fromAction) return fromAction;
  for (const hint of proposal.target_hints ?? []) {
    const pid = cleanString(hint?.project_id);
    if (pid) return pid;
  }
  return "";
}

export function shortFeedbackHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

export function clipFeedbackText(text: string, max: number): string {
  const flat = redactSensitiveText(text).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function computeLagMs(createdAt: string | undefined, actedAt: string | undefined): number | null {
  if (!createdAt || !actedAt) return null;
  const a = Date.parse(createdAt);
  const b = Date.parse(actedAt);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round(b - a) : null;
}

function extractEventIds(refs: string[]): number[] {
  return [...new Set(refs.flatMap((ref) => {
    const match = /^external_event:(\d+)$/.exec(ref.trim());
    return match ? [Number(match[1])] : [];
  }))];
}

function earliestSourceTime(db: RunnerDatabase, eventIds: number[]): string {
  if (eventIds.length === 0) return "";
  const row = db.sqlite.query<{ at: string | null }, number[]>(
    `select min(occurred_at) as at from external_events where id in (${eventIds.map(() => "?").join(",")})`
  ).get(...eventIds);
  return row?.at ?? "";
}

function safeStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}
