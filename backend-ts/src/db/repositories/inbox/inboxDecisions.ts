import type { RunnerDatabase } from "../../database.ts";
import { lastInsertID } from "../../sql.ts";

/** TD-1 3.3：六种结论加两个系统结论；ADR-XW-0101 加 run_skill（按已授权的业务技能办）。 */
export const INBOX_CONCLUSIONS = [
  "ignore", "remember", "reply_draft", "todo", "reminder", "triage_issue", "run_skill", "direct_task", "needs_review", "superseded"
] as const;
export type InboxConclusion = typeof INBOX_CONCLUSIONS[number];

export type InboxDecisionRecord = {
  id: number;
  triage_run_id: number;
  inbox_chat_id: number;
  conclusion: InboxConclusion;
  reason: string;
  purpose: string;
  event_ids: number[];
  project_id: string;
  proposal_id: string;
  attention_item_id: number;
  memory_ids: string[];
  status: "active" | "superseded";
  created_at: string;
};

export type InboxDecisionCreate = Pick<InboxDecisionRecord, "triage_run_id" | "inbox_chat_id" | "conclusion" | "event_ids"> &
  Partial<Pick<InboxDecisionRecord, "reason" | "purpose" | "project_id" | "proposal_id" | "attention_item_id" | "memory_ids">>;

export function createInboxDecision(db: RunnerDatabase, input: InboxDecisionCreate, timestamp = new Date()): InboxDecisionRecord {
  if (!INBOX_CONCLUSIONS.includes(input.conclusion)) throw new Error(`conclusion must be one of: ${INBOX_CONCLUSIONS.join(", ")}`);
  if (input.event_ids.length === 0) throw new Error("inbox decision must cover at least one event");
  db.sqlite.run(
    `insert into inbox_decisions (triage_run_id, inbox_chat_id, conclusion, reason, purpose, event_ids_json, project_id,
       proposal_id, attention_item_id, memory_ids_json, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [input.triage_run_id, input.inbox_chat_id, input.conclusion, input.reason ?? "", input.purpose ?? "",
      JSON.stringify(input.event_ids), input.project_id ?? "", input.proposal_id ?? "", input.attention_item_id ?? 0,
      JSON.stringify(input.memory_ids ?? []), timestamp.toISOString()]
  );
  const id = lastInsertID(db);
  return getInboxDecision(db, id)!;
}

export function getInboxDecision(db: RunnerDatabase, id: number): InboxDecisionRecord | null {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const row = db.sqlite.query<Record<string, unknown>, [number]>("select * from inbox_decisions where id=?").get(id);
  return row ? mapInboxDecision(row) : null;
}

/** 产生某个提案的结论（最新一条）。 */
export function getInboxDecisionByProposal(db: RunnerDatabase, proposalId: string): InboxDecisionRecord | null {
  if (proposalId === "") return null;
  const row = db.sqlite.query<Record<string, unknown>, [string]>(
    "select * from inbox_decisions where proposal_id=? order by id desc limit 1"
  ).get(proposalId);
  return row ? mapInboxDecision(row) : null;
}

/** 按会话新到旧列出结论（走 idx_inbox_decisions_chat）。 */
export function listInboxDecisions(db: RunnerDatabase, inboxChatId: number, limit = 100): InboxDecisionRecord[] {
  return db.sqlite.query<Record<string, unknown>, [number, number]>(
    "select * from inbox_decisions where inbox_chat_id=? order by id desc limit ?"
  ).all(inboxChatId, limit).map(mapInboxDecision);
}

/** 某次分拣 run 产生的结论，按 id 升序。 */
export function listInboxDecisionsByRun(db: RunnerDatabase, triageRunId: number): InboxDecisionRecord[] {
  return db.sqlite.query<Record<string, unknown>, [number]>(
    "select * from inbox_decisions where triage_run_id=? order by id"
  ).all(triageRunId).map(mapInboxDecision);
}

function mapInboxDecision(row: Record<string, unknown>): InboxDecisionRecord {
  return {
    id: Number(row.id),
    triage_run_id: Number(row.triage_run_id),
    inbox_chat_id: Number(row.inbox_chat_id),
    conclusion: String(row.conclusion) as InboxConclusion,
    reason: String(row.reason ?? ""),
    purpose: String(row.purpose ?? ""),
    event_ids: jsonArray(row.event_ids_json).map(Number),
    project_id: String(row.project_id ?? ""),
    proposal_id: String(row.proposal_id ?? ""),
    attention_item_id: Number(row.attention_item_id ?? 0),
    memory_ids: jsonArray(row.memory_ids_json).map(String),
    status: row.status === "superseded" ? "superseded" : "active",
    created_at: String(row.created_at ?? "")
  };
}

function jsonArray(value: unknown): unknown[] {
  try {
    const parsed = JSON.parse(String(value ?? "[]"));
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}
