/** ADR-XW-0102：会话总结的只读访问。叶子模块：只依赖数据库，分拣链路可以放心引用。 */
import type { RunnerDatabase } from "../../db/database.ts";

export type OwnSessionStatus = "in_progress" | "done" | "blocked";
export type OwnSessionSummary = {
  session_key: string; agent: string; machine: string; cwd: string; branch: string; project_id: string;
  /** 停在一半时还差什么；做完了、在等别人、看不出来都为空 */
  remaining: string;
  headline: string; summary: string; status: OwnSessionStatus; people: string[]; covered_seq: number;
  started_at: string; last_turn_at: string; generated_by: "rule" | "model"; updated_at: string;
};
export type SummaryRow = Omit<OwnSessionSummary, "people"> & { people_json: string; excluded: number };
export function readOwnSessionSummary(db: RunnerDatabase, key: string): OwnSessionSummary | null {
  const row = db.sqlite.query<SummaryRow, [string]>("select * from own_session_summaries where session_key=? and excluded=0").get(key);
  return row ? toSummary(row) : null;
}

export function listOwnSessionSummaries(db: RunnerDatabase, options: { since?: string; limit?: number } = {}): OwnSessionSummary[] {
  return db.sqlite.query<SummaryRow, [string, number]>(
    `select * from own_session_summaries where excluded=0 and headline<>'' and julianday(last_turn_at)>=julianday(?)
     order by last_turn_at desc, session_key limit ?`
  ).all(options.since ?? "1970-01-01T00:00:00.000Z", options.limit ?? 50).map(toSummary);
}

export function toSummary(row: SummaryRow): OwnSessionSummary {
  const { people_json, excluded: _excluded, ...rest } = row;
  let people: string[] = [];
  try { people = (JSON.parse(people_json) as unknown[]).filter((item): item is string => typeof item === "string"); } catch { /* 坏数据当没有 */ }
  return { ...rest, people };
}
