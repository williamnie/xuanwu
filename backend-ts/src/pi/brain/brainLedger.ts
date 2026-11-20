/**
 * R2：玄武的账本（pi_brain_events）。各条流水线做过的事写一行，R3 的现状摘要和只读工具从这里读。
 *
 * - 账本不是事实来源：任何执行都必须读权威表，不许根据这里的文字做判断。
 * - 写入绝不向外抛错，也不要在调用方的事务里调用（事务提交之后再写），账本写失败不影响业务。
 * - title 可能含第三方内容，这里只脱敏、截断；读出来给模型看时由读取方中和（R3）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";

export const BRAIN_EVENT_ORIGINS = [
  "inbox_triage", "inbox_review", "inbox_autonomy", "owner_decision", "owner_turn", "supervisor_recovery", "acceptance", "handoff", "brief", "reminder", "memory", "weapon", "proactive", "skill", "own_session"
] as const;
export type BrainEventOrigin = typeof BRAIN_EVENT_ORIGINS[number];
export type BrainEventImportance = "info" | "notice" | "needs_owner";

export const BRAIN_EVENT_TITLE_MAX = 80;
export const BRAIN_EVENT_DETAIL_MAX = 2000;
const LIST_LIMIT_MAX = 100;

export type BrainEventInput = {
  origin: BrainEventOrigin;
  kind: string;
  /** proposal:<id>、pi_action:<id>、issue:<n>、run:<id>、inbox_chat:<n>、brief:<n>、reminder:<id>、memory:<id> */
  subjectRef?: string;
  projectId?: string;
  title: string;
  importance?: BrainEventImportance;
  detail?: Record<string, unknown>;
  now?: Date;
};

export type BrainEvent = {
  id: number;
  origin: string;
  kind: string;
  subject_ref: string;
  project_id: string;
  title: string;
  importance: BrainEventImportance;
  detail: Record<string, unknown>;
  created_at: string;
};

export function recordBrainEvent(db: RunnerDatabase, input: BrainEventInput): void {
  try {
    const title = Array.from(redactSensitiveText(cleanString(input.title)).replace(/\s+/g, " ")).slice(0, BRAIN_EVENT_TITLE_MAX).join("");
    const detailText = JSON.stringify(input.detail ?? {});
    const detail = detailText.length > BRAIN_EVENT_DETAIL_MAX ? "{\"truncated\":true}" : detailText;
    db.sqlite.run(
      `insert into pi_brain_events (origin, kind, subject_ref, project_id, title, importance, detail_json, created_at)
       values (?, ?, ?, ?, ?, ?, ?, ?)`,
      [input.origin, cleanString(input.kind), cleanString(input.subjectRef), cleanString(input.projectId), title,
        input.importance ?? "info", detail, (input.now ?? new Date()).toISOString()]
    );
  } catch (error) {
    console.warn("[brain-ledger] failed to record event:", error instanceof Error ? error.message : error);
  }
}

export type BrainEventFilter = {
  sinceId?: number;
  sinceTime?: Date;
  origin?: string;
  importance?: BrainEventImportance[];
  limit?: number;
};

/** 按 id 倒序（新的在前）。 */
export function listBrainEvents(db: RunnerDatabase, filter: BrainEventFilter = {}): BrainEvent[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.sinceId) { where.push("id > ?"); params.push(filter.sinceId); }
  if (filter.sinceTime) { where.push("created_at >= ?"); params.push(filter.sinceTime.toISOString()); }
  if (filter.origin) { where.push("origin = ?"); params.push(filter.origin); }
  if (filter.importance?.length) {
    where.push(`importance in (${filter.importance.map(() => "?").join(",")})`);
    params.push(...filter.importance);
  }
  const limit = Math.min(Math.max(1, Math.floor(filter.limit ?? 30)), LIST_LIMIT_MAX);
  const rows = db.sqlite.query<Record<string, unknown>, (string | number)[]>(
    `select id, origin, kind, subject_ref, project_id, title, importance, detail_json, created_at from pi_brain_events
     ${where.length ? `where ${where.join(" and ")}` : ""} order by id desc limit ${limit}`
  ).all(...params);
  return rows.map((row) => ({
    id: Number(row.id), origin: String(row.origin), kind: String(row.kind), subject_ref: String(row.subject_ref),
    project_id: String(row.project_id), title: String(row.title), importance: String(row.importance) as BrainEventImportance,
    detail: parseDetail(row.detail_json), created_at: String(row.created_at)
  }));
}

function parseDetail(value: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(value ?? "{}"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}
