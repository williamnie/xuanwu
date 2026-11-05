/**
 * 上手第 5 步"第一次汇报"：用过去 24 小时的真实消息说"有几件需要你"，然后带到待我处理。
 * 只读：数消息、分拣结论和待你决定的事；还在分拣的会话单独报出来，页面可以过一会儿再看。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { listPendingDecisions } from "../contact/pendingDecisions.ts";

export const FIRST_REPORT_WINDOW_HOURS = 24;
const NEEDS_YOU_LIST = 5;

export type FirstReport = {
  window_hours: number;
  new_messages: number;
  chats: number;
  conclusions: Record<string, number>;
  needs_you: Array<{ ref: string; summary: string }>;
  needs_you_total: number;
  /** 还有待分拣消息的会话数 */
  triaging: number;
  failed_triage_runs: number;
};

export function firstReport(db: RunnerDatabase, now = new Date()): FirstReport {
  const from = new Date(now.getTime() - FIRST_REPORT_WINDOW_HOURS * 60 * 60_000).toISOString();
  const to = now.toISOString();
  const conclusions: Record<string, number> = {};
  for (const row of db.sqlite.query<{ conclusion: string; n: number }, [string, string]>(`
    select conclusion, count(*) as n from inbox_decisions
    where julianday(created_at) > julianday(?) and julianday(created_at) <= julianday(?) group by conclusion order by conclusion
  `).all(from, to)) conclusions[row.conclusion] = row.n;
  const pending = listPendingDecisions(db);
  return {
    window_hours: FIRST_REPORT_WINDOW_HOURS,
    new_messages: count(db, `select count(*) as n from external_events where inbox_chat_id>0 and is_self=0
      and julianday(received_at) > julianday(?) and julianday(received_at) <= julianday(?)`, from, to),
    chats: count(db, `select count(distinct inbox_chat_id) as n from external_events where inbox_chat_id>0 and is_self=0
      and julianday(received_at) > julianday(?) and julianday(received_at) <= julianday(?)`, from, to),
    conclusions,
    needs_you: pending.slice(-NEEDS_YOU_LIST).reverse().map((item) => ({ ref: item.ref, summary: item.summary })),
    needs_you_total: pending.length,
    triaging: count(db, `select count(distinct inbox_chat_id) as n from external_events where inbox_chat_id>0 and inbox_status='pending'`),
    failed_triage_runs: count(db, `select count(*) as n from inbox_triage_runs where status='failed'
      and julianday(updated_at) > julianday(?) and julianday(updated_at) <= julianday(?)`, from, to)
  };
}

function count(db: RunnerDatabase, sql: string, ...params: string[]): number {
  return Number(db.sqlite.query<{ n: number }, string[]>(sql).get(...params)?.n ?? 0);
}
