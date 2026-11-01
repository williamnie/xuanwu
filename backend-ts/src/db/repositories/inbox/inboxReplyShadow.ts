import type { RunnerDatabase } from "../../database.ts";
import { lastInsertID } from "../../sql.ts";

/** TD-1 10.4 代回复影子评测的数据访问。比对逻辑在 `pi/inbox/replyShadow.ts`。 */
export type ReplyShadowOutcome =
  /** 等待本人回复或窗口到期 */
  | "pending"
  /** 有草稿，本人也回了：再由小模型判断意图与事实 */
  | "both_replied"
  /** 无草稿，但本人回了 */
  | "missed_reply"
  /** 有草稿，本人在窗口内没回 */
  | "draft_unneeded"
  /** 无草稿，本人也没回 */
  | "both_silent";

export type ReplyShadowJudgeStatus = "" | "skipped" | "ok" | "failed";
export type ReplyShadowHandling = "" | "unhandled" | "sent_as_is" | "minor_edit" | "major_edit" | "discarded";
export const REPLY_SHADOW_HANDLINGS: readonly ReplyShadowHandling[] = ["unhandled", "sent_as_is", "minor_edit", "major_edit", "discarded"];

export type ReplyShadowRecord = {
  id: number;
  triage_run_id: number;
  inbox_chat_id: number;
  source: string;
  person_key: string;
  decision_id: number;
  conclusion: string;
  proposal_id: string;
  draft: string;
  draft_at: string;
  anchor_event_id: number;
  anchor_at: string;
  self_event_id: number;
  self_reply_at: string;
  outcome: ReplyShadowOutcome;
  judge_status: ReplyShadowJudgeStatus;
  judge_model: string;
  judge_json: string;
  user_handling: ReplyShadowHandling;
  created_at: string;
  updated_at: string;
};

export type ReplyShadowCreate = Pick<ReplyShadowRecord,
  "triage_run_id" | "inbox_chat_id" | "source" | "person_key" | "decision_id" | "conclusion" | "proposal_id" | "draft" |
  "draft_at" | "anchor_event_id" | "anchor_at">;

/** 已有同 run 的行时不重复写入，返回已有行。 */
export function createReplyShadow(db: RunnerDatabase, input: ReplyShadowCreate, timestamp = new Date()): ReplyShadowRecord {
  const now = timestamp.toISOString();
  db.sqlite.run(
    `insert or ignore into inbox_reply_shadow (triage_run_id, inbox_chat_id, source, person_key, decision_id, conclusion, proposal_id,
       draft, draft_at, anchor_event_id, anchor_at, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [input.triage_run_id, input.inbox_chat_id, input.source, input.person_key, input.decision_id, input.conclusion, input.proposal_id,
      input.draft, input.draft_at, input.anchor_event_id, input.anchor_at, now, now]
  );
  return getReplyShadowByRun(db, input.triage_run_id) ?? getReplyShadow(db, lastInsertID(db))!;
}

export function getReplyShadow(db: RunnerDatabase, id: number): ReplyShadowRecord | null {
  const row = db.sqlite.query<Record<string, unknown>, [number]>("select * from inbox_reply_shadow where id=?").get(id);
  return row ? mapReplyShadow(row) : null;
}

export function getReplyShadowByRun(db: RunnerDatabase, runId: number): ReplyShadowRecord | null {
  const row = db.sqlite.query<Record<string, unknown>, [number]>("select * from inbox_reply_shadow where triage_run_id=?").get(runId);
  return row ? mapReplyShadow(row) : null;
}

export function listPendingReplyShadows(db: RunnerDatabase, limit = 100): ReplyShadowRecord[] {
  return db.sqlite.query<Record<string, unknown>, [number]>(
    "select * from inbox_reply_shadow where outcome='pending' order by anchor_at, id limit ?"
  ).all(Math.max(1, Math.floor(limit))).map(mapReplyShadow);
}

/** 已分拣（applied / skipped）但还没有影子行的 run，旧到新。 */
export function listReplyShadowCandidateRuns(db: RunnerDatabase, limit = 100): { id: number; inbox_chat_id: number; updated_at: string }[] {
  return db.sqlite.query<{ id: number; inbox_chat_id: number; updated_at: string }, [number]>(
    `select r.id, r.inbox_chat_id, r.updated_at from inbox_triage_runs r
       left join inbox_reply_shadow s on s.triage_run_id=r.id
      where s.id is null and r.status in ('applied','skipped') order by r.id limit ?`
  ).all(Math.max(1, Math.floor(limit)));
}

export type ReplyShadowPatch = Partial<Pick<ReplyShadowRecord,
  "self_event_id" | "self_reply_at" | "outcome" | "judge_status" | "judge_model" | "judge_json" | "user_handling">>;

export function updateReplyShadow(db: RunnerDatabase, id: number, patch: ReplyShadowPatch, timestamp = new Date()): void {
  const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return;
  db.sqlite.run(
    `update inbox_reply_shadow set ${entries.map(([key]) => `${key}=?`).join(", ")}, updated_at=? where id=?`,
    [...entries.map(([, value]) => value as string | number), timestamp.toISOString(), id]
  );
}

/** 按草稿对应的结论或提案记录用户对草稿的处理（TD-3 / TD-5 的审批与编辑流程调用）。返回更新的行数。 */
export function setReplyShadowHandling(
  db: RunnerDatabase, target: { decisionId?: number; proposalId?: string }, handling: ReplyShadowHandling, timestamp = new Date()
): number {
  if (!REPLY_SHADOW_HANDLINGS.includes(handling)) throw new Error(`invalid reply shadow handling: ${handling}`);
  const where = target.decisionId ? "decision_id=?" : target.proposalId ? "proposal_id=?" : "";
  if (!where) return 0;
  const result = db.sqlite.run(
    `update inbox_reply_shadow set user_handling=?, updated_at=? where ${where} and draft<>''`,
    [handling, timestamp.toISOString(), target.decisionId || target.proposalId!]
  );
  return result.changes;
}

export function listReplyShadows(
  db: RunnerDatabase, filter: { source?: string; inboxChatId?: number; since?: string } = {}
): ReplyShadowRecord[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (filter.source) { where.push("source=?"); args.push(filter.source); }
  if (filter.inboxChatId) { where.push("inbox_chat_id=?"); args.push(filter.inboxChatId); }
  if (filter.since) { where.push("anchor_at>=?"); args.push(filter.since); }
  return db.sqlite.query<Record<string, unknown>, (string | number)[]>(
    `select * from inbox_reply_shadow ${where.length ? `where ${where.join(" and ")}` : ""} order by id`
  ).all(...args).map(mapReplyShadow);
}

function mapReplyShadow(row: Record<string, unknown>): ReplyShadowRecord {
  return {
    ...(row as unknown as ReplyShadowRecord),
    id: Number(row.id), triage_run_id: Number(row.triage_run_id), inbox_chat_id: Number(row.inbox_chat_id),
    decision_id: Number(row.decision_id), anchor_event_id: Number(row.anchor_event_id), self_event_id: Number(row.self_event_id)
  };
}
