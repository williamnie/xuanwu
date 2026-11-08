import type { RunnerDatabase } from "../db/database.ts";
import { redactSensitiveText } from "../util/redact.ts";
import type { AgentSessionReport } from "./externalAgentSessions.ts";
import type { ContinuationStatus, ContinuationUpdate } from "./sessionContinuationTypes.ts";

export type ContinuationRow = {
  id: string; session_key: string; client_message_id: string; device_id: string; cwd: string; text: string;
  status: ContinuationStatus; reason: string; turn_seq: number; native_turn_id: string;
  native_prompt_seen: number; native_stop_seen: number; created_at: string; updated_at: string;
};
export const terminalContinuation = (status: string) => status === "completed" || status === "failed";
/** Core startup only, before serving requests; constructing a router/service never recovers work. */
export function recoverInterruptedSessionContinuations(db: RunnerDatabase, now = new Date()): number {
  return db.sqlite.run(
    "update external_agent_messages set status='failed',reason=?,updated_at=? where status not in ('completed','failed')",
    ["服务已重启，投递结果未知，请查看会话；不会自动重发", now.toISOString()]
  ).changes;
}
export function continuationRow(db: RunnerDatabase, id: string) {
  return db.sqlite.query<ContinuationRow, [string]>("select * from external_agent_messages where id=?").get(id);
}
export function publicContinuation(row: ContinuationRow) {
  return { message_id: row.id, client_message_id: row.client_message_id, status: row.status, ...(row.reason ? { reason: row.reason } : {}),
    ...(row.turn_seq ? { turn_seq: row.turn_seq } : {}), created_at: row.created_at, updated_at: row.updated_at };
}

function ensureTurn(db: RunnerDatabase, row: ContinuationRow): number {
  if (row.turn_seq) return row.turn_seq;
  const seq = (db.sqlite.query<{ n: number }, [string]>("select coalesce(max(seq),0)+1 as n from external_agent_turns where session_key=?").get(row.session_key)?.n ?? 1);
  db.sqlite.run("insert into external_agent_turns(session_key,seq,user_text,prompted_at) values(?,?,?,?)", [row.session_key, seq, row.text, row.created_at]);
  db.sqlite.run("update external_agent_messages set turn_seq=? where id=?", [seq, row.id]);
  db.sqlite.run("update external_agent_sessions set last_prompt_at=?,updated_at=max(updated_at,?),ended_at='' where id=?", [row.created_at, row.created_at, row.session_key]);
  row.turn_seq = seq;
  return seq;
}

/** Executor events write exactly one bound turn, even if global native hooks also fire. */
export function applyContinuationUpdate(db: RunnerDatabase, update: ContinuationUpdate, now = new Date()): void {
  const at = now.toISOString();
  db.transaction(() => {
    const row = continuationRow(db, update.message_id);
    if (!row || terminalContinuation(row.status)) return;
    if (update.status === row.status && !update.text && (!update.reason || update.reason === row.reason) && (!update.turn_id || update.turn_id === row.native_turn_id)) return;
    if (["delivered", "sending"].includes(update.status) && ["running", "waiting_approval"].includes(row.status)) return;
    if (update.status !== "sending" && update.status !== "failed") ensureTurn(db, row);
    if (update.status === "completed") {
      const existing = db.sqlite.query<{ assistant_text: string }, [string, number]>("select assistant_text from external_agent_turns where session_key=? and seq=?").get(row.session_key, row.turn_seq);
      const text = redactSensitiveText(update.text?.trim() || existing?.assistant_text || "").slice(-16_000);
      db.sqlite.run("update external_agent_turns set assistant_text=?,finished_at=?,turn_id=? where session_key=? and seq=?", [text, at, update.turn_id || row.native_turn_id, row.session_key, row.turn_seq]);
      db.sqlite.run("update external_agent_sessions set last_turn_at=?,updated_at=max(updated_at,?) where id=?", [at, at, row.session_key]);
    }
    db.sqlite.run("update external_agent_messages set status=?,reason=?,native_turn_id=coalesce(nullif(?,''),native_turn_id),updated_at=? where id=?",
      [update.status, update.reason ?? "", update.turn_id ?? "", at, row.id]);
  }).immediate();
}

/** Native report correlation is restricted to this accepted message and its bound turn. */
export function reconcileContinuationReport(db: RunnerDatabase, deviceId: string, report: AgentSessionReport): boolean {
  if (report.event === "end") return false;
  const key = `${report.agent}:${report.session_id}`;
  const rows = db.sqlite.query<ContinuationRow, [string, string]>(`select * from external_agent_messages where session_key=? and device_id=? and status<>'failed' order by created_at desc limit 2`).all(key, deviceId);
  for (const row of rows) {
    if (terminalContinuation(row.status) && report.at < row.created_at) continue;
    if (report.event === "prompt") {
      if (row.native_prompt_seen || redactSensitiveText((report.text ?? "").trim()).slice(0, 4000) !== row.text) continue;
      // A later identical human prompt is a new turn, not a duplicate native hook.
      if (terminalContinuation(row.status) && report.at > row.updated_at) continue;
      ensureTurn(db, row);
      db.sqlite.run("update external_agent_messages set native_prompt_seen=1 where id=?", [row.id]);
      return true;
    }
    const latest = db.sqlite.query<{ seq: number }, [string]>("select seq from external_agent_turns where session_key=? order by seq desc limit 1").get(key);
    if (!row.turn_seq || latest?.seq !== row.turn_seq) continue;
    if (report.turn_id && row.native_turn_id && report.turn_id !== row.native_turn_id) continue;
    if (row.native_stop_seen) {
      const existing = db.sqlite.query<{ assistant_text: string }, [string, number]>("select assistant_text from external_agent_turns where session_key=? and seq=?").get(key, row.turn_seq);
      if (existing?.assistant_text === redactSensitiveText((report.text ?? "").trim()).slice(-16_000)) return true;
      continue;
    }
    if (!row.native_prompt_seen && !report.turn_id) continue;
    db.sqlite.run("update external_agent_turns set assistant_text=?,finished_at=?,turn_id=? where session_key=? and seq=?", [redactSensitiveText((report.text ?? "").trim()).slice(-16_000), report.at, report.turn_id ?? row.native_turn_id, key, row.turn_seq]);
    db.sqlite.run("update external_agent_messages set native_stop_seen=1 where id=?", [row.id]);
    // Completion is still confirmed by provider Stop + idle (or Codex terminal event).
    return true;
  }
  return false;
}
