import type { RunnerDatabase } from "../../database.ts";
import type { InboxTriageRunRecord, InboxTriageRunStatus } from "./inboxTriageRuns.ts";

/**
 * TD-5 第 7 节 / TD-1 10.2：分拣调试里的"判断错了"标注。每个 run 至多一条，再标即覆盖。
 * 期望结论只能是模型可输出的六种（needs_review / superseded 是系统结论，不作标准答案）。
 */
export const ANNOTATION_CONCLUSIONS = ["ignore", "remember", "reply_draft", "todo", "reminder", "triage_issue"] as const;
export type AnnotationConclusion = typeof ANNOTATION_CONCLUSIONS[number];
export const ANNOTATION_NOTE_MAX_CHARS = 200;

export type InboxTriageAnnotationRecord = {
  id: number;
  triage_run_id: number;
  inbox_chat_id: number;
  expected_conclusion: AnnotationConclusion;
  expected_project: string;
  note: string;
  /** 标注时玄武的判断（该 run 结论里最强的一个，TD-1 10.3 口径） */
  predicted_conclusion: string;
  event_ids: number[];
  actor: string;
  created_at: string;
  updated_at: string;
};

export type InboxTriageAnnotationInput = Pick<InboxTriageAnnotationRecord,
  "triage_run_id" | "inbox_chat_id" | "expected_conclusion" | "expected_project" | "note" | "predicted_conclusion" | "event_ids" | "actor">;

export function getInboxTriageAnnotation(db: RunnerDatabase, triageRunId: number): InboxTriageAnnotationRecord | null {
  const row = db.sqlite.query<Record<string, unknown>, [number]>(
    "select * from inbox_triage_annotations where triage_run_id=?"
  ).get(triageRunId);
  return row ? mapAnnotation(row) : null;
}

export function listInboxTriageAnnotationsByRuns(db: RunnerDatabase, runIds: number[]): Map<number, InboxTriageAnnotationRecord> {
  if (runIds.length === 0) return new Map();
  const rows = db.sqlite.query<Record<string, unknown>, number[]>(
    `select * from inbox_triage_annotations where triage_run_id in (${runIds.map(() => "?").join(", ")})`
  ).all(...runIds);
  return new Map(rows.map((row) => { const record = mapAnnotation(row); return [record.triage_run_id, record]; }));
}

/** 全部标注，按 run 升序（导出标注集用）。 */
export function listInboxTriageAnnotations(db: RunnerDatabase): InboxTriageAnnotationRecord[] {
  return db.sqlite.query<Record<string, unknown>, []>("select * from inbox_triage_annotations order by triage_run_id")
    .all().map(mapAnnotation);
}

/** 一个 run 可以有多个同类结论。优先匹配标注的消息；整段标注只在原项目明确时展示项目纠正。 */
export function listInboxChatAnnotationCorrections(db: RunnerDatabase, inboxChatId: number, limit: number) {
  const rows = db.sqlite.query<Record<string, unknown>, [number, number]>(
    `select a.*, d.project_id as predicted_project, coalesce(nullif(d.purpose,''),d.reason,'') as detail
     from inbox_triage_annotations a
     left join inbox_decisions d on d.id=coalesce(
       (select min(x.id) from inbox_decisions x where x.inbox_chat_id=a.inbox_chat_id and x.triage_run_id=a.triage_run_id
          and x.conclusion=a.predicted_conclusion and x.event_ids_json=a.event_ids_json
        having min(x.project_id)=max(x.project_id)),
       (select min(x.id) from inbox_decisions x where x.inbox_chat_id=a.inbox_chat_id and x.triage_run_id=a.triage_run_id
          and x.conclusion=a.predicted_conclusion
        having a.expected_conclusion<>a.predicted_conclusion or min(x.project_id)=max(x.project_id)))
     where a.inbox_chat_id=? and (a.expected_conclusion<>a.predicted_conclusion or
       (a.expected_conclusion='triage_issue' and a.expected_project<>'' and d.project_id<>a.expected_project))
     order by a.updated_at desc, a.id desc limit ?`
  ).all(inboxChatId, Math.max(0, Math.floor(limit)));
  return rows.map(row => ({ ...mapAnnotation(row), predicted_project: String(row.predicted_project ?? ""), detail: String(row.detail) }));
}

export function upsertInboxTriageAnnotation(db: RunnerDatabase, input: InboxTriageAnnotationInput, timestamp = new Date()): InboxTriageAnnotationRecord {
  const now = timestamp.toISOString();
  db.sqlite.run(
    `insert into inbox_triage_annotations (triage_run_id, inbox_chat_id, expected_conclusion, expected_project, note,
       predicted_conclusion, event_ids_json, actor, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     on conflict(triage_run_id) do update set expected_conclusion=excluded.expected_conclusion,
       expected_project=excluded.expected_project, note=excluded.note, predicted_conclusion=excluded.predicted_conclusion,
       event_ids_json=excluded.event_ids_json, actor=excluded.actor, updated_at=excluded.updated_at`,
    [input.triage_run_id, input.inbox_chat_id, input.expected_conclusion, input.expected_project, input.note,
      input.predicted_conclusion, JSON.stringify(input.event_ids), input.actor, now, now]
  );
  return getInboxTriageAnnotation(db, input.triage_run_id)!;
}

export function deleteInboxTriageAnnotation(db: RunnerDatabase, triageRunId: number): boolean {
  return db.sqlite.run("delete from inbox_triage_annotations where triage_run_id=?", [triageRunId]).changes > 0;
}

export type InboxTriageRunPageFilter = {
  chatId?: number;
  status?: InboxTriageRunStatus;
  /** true 只要已标注的，false 只要未标注的 */
  annotated?: boolean;
  beforeId?: number;
  limit: number;
};

/** 分拣调试列表：跨会话、新到旧，按 id 游标分页。 */
export function listInboxTriageRunPage(db: RunnerDatabase, filter: InboxTriageRunPageFilter): InboxTriageRunRecord[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (filter.chatId !== undefined) { where.push("r.inbox_chat_id=?"); args.push(filter.chatId); }
  if (filter.status !== undefined) { where.push("r.status=?"); args.push(filter.status); }
  if (filter.beforeId !== undefined) { where.push("r.id<?"); args.push(filter.beforeId); }
  if (filter.annotated === true) where.push("a.id is not null");
  if (filter.annotated === false) where.push("a.id is null");
  const rows = db.sqlite.query<Record<string, unknown>, (string | number)[]>(
    `select r.* from inbox_triage_runs r left join inbox_triage_annotations a on a.triage_run_id=r.id
     ${where.length ? `where ${where.join(" and ")}` : ""} order by r.id desc limit ?`
  ).all(...args, Math.max(1, Math.floor(filter.limit)));
  return rows.map((row) => ({
    ...(row as unknown as InboxTriageRunRecord),
    id: Number(row.id), inbox_chat_id: Number(row.inbox_chat_id), bundle_id: Number(row.bundle_id),
    first_event_id: Number(row.first_event_id), last_event_id: Number(row.last_event_id),
    input_tokens: Number(row.input_tokens), output_tokens: Number(row.output_tokens)
  }));
}

function mapAnnotation(row: Record<string, unknown>): InboxTriageAnnotationRecord {
  return {
    id: Number(row.id),
    triage_run_id: Number(row.triage_run_id),
    inbox_chat_id: Number(row.inbox_chat_id),
    expected_conclusion: String(row.expected_conclusion) as AnnotationConclusion,
    expected_project: String(row.expected_project ?? ""),
    note: String(row.note ?? ""),
    predicted_conclusion: String(row.predicted_conclusion ?? ""),
    event_ids: parseIds(row.event_ids_json),
    actor: String(row.actor ?? ""),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at)
  };
}

function parseIds(value: unknown): number[] {
  try {
    const parsed = JSON.parse(String(value ?? "[]"));
    return Array.isArray(parsed) ? parsed.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0) : [];
  } catch { return []; }
}
