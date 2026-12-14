import type { RunnerDatabase } from "../../database.ts";
import { lastInsertID } from "../../sql.ts";

/** TD-1 4.4。S3 只提供建档与读取，调度与分拣（S4/S5）在此之上实现。 */
/** pace：Jev 判断这段话已说完 / 紧急，提前分拣（triagePacing） */
export type InboxTriageTrigger = "quiet_window" | "max_wait" | "manual" | "pace" | "replay";
export type InboxTriageRunStatus = "running" | "applied" | "invalid" | "failed" | "skipped";

export type InboxTriageRunRecord = {
  id: number;
  inbox_chat_id: number;
  bundle_id: number;
  first_event_id: number;
  last_event_id: number;
  trigger: InboxTriageTrigger;
  prefilter_json: string;
  model: string;
  prompt_version: string;
  input_tokens: number;
  output_tokens: number;
  output_json: string;
  status: InboxTriageRunStatus;
  error: string;
  created_at: string;
  updated_at: string;
};

export type InboxTriageRunCreate = Pick<InboxTriageRunRecord,
  "inbox_chat_id" | "first_event_id" | "last_event_id" | "trigger" | "prompt_version"> &
  Partial<Pick<InboxTriageRunRecord, "bundle_id" | "model" | "prefilter_json">>;

export function createInboxTriageRun(db: RunnerDatabase, input: InboxTriageRunCreate, timestamp = new Date()): InboxTriageRunRecord {
  if (input.prompt_version.trim() === "") throw new Error("inbox triage run requires prompt_version");
  const now = timestamp.toISOString();
  db.sqlite.run(
    `insert into inbox_triage_runs (inbox_chat_id, bundle_id, first_event_id, last_event_id, trigger, prefilter_json,
       model, prompt_version, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [input.inbox_chat_id, input.bundle_id ?? 0, input.first_event_id, input.last_event_id, input.trigger,
      input.prefilter_json ?? "{}", input.model ?? "", input.prompt_version, now, now]
  );
  return getInboxTriageRun(db, lastInsertID(db))!;
}

export function getInboxTriageRun(db: RunnerDatabase, id: number): InboxTriageRunRecord | null {
  const row = db.sqlite.query<Record<string, unknown>, [number]>("select * from inbox_triage_runs where id=?").get(id);
  return row ? mapInboxTriageRun(row) : null;
}

/** 会话最近的分拣 run，新到旧。 */
export function listInboxTriageRuns(db: RunnerDatabase, inboxChatId: number, limit = 10): InboxTriageRunRecord[] {
  return db.sqlite.query<Record<string, unknown>, [number, number]>(
    "select * from inbox_triage_runs where inbox_chat_id=? order by id desc limit ?"
  ).all(inboxChatId, Math.max(1, Math.floor(limit))).map(mapInboxTriageRun);
}

function mapInboxTriageRun(row: Record<string, unknown>): InboxTriageRunRecord {
  return {
    ...(row as unknown as InboxTriageRunRecord),
    id: Number(row.id), inbox_chat_id: Number(row.inbox_chat_id), bundle_id: Number(row.bundle_id),
    first_event_id: Number(row.first_event_id), last_event_id: Number(row.last_event_id),
    input_tokens: Number(row.input_tokens), output_tokens: Number(row.output_tokens)
  };
}

export type InboxTriageRunPatch = Partial<Pick<InboxTriageRunRecord,
  "bundle_id" | "model" | "input_tokens" | "output_tokens" | "output_json" | "status" | "error" | "prefilter_json">>;

/** S5：runner 写模型信息与结果；apply 在同一事务里把状态改为 applied / invalid。 */
export function updateInboxTriageRun(db: RunnerDatabase, id: number, patch: InboxTriageRunPatch, timestamp = new Date()): void {
  const sets: string[] = [];
  const args: (string | number)[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    sets.push(`${key}=?`);
    args.push(key === "error" ? String(value).slice(0, 2000) : value as string | number);
  }
  if (sets.length === 0) return;
  db.sqlite.run(`update inbox_triage_runs set ${sets.join(", ")}, updated_at=? where id=?`, [...args, timestamp.toISOString(), id]);
}
