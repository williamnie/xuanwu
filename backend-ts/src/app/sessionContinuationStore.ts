import { isApprovalPrompt, type ApprovalPrompt } from "../providers/core/approvalPrompt.ts";
import { desktopTurns, latestDesktopTurn, insertDesktopTurn, finishDesktopTurn } from "./desktopTurnStore.ts";
import type { RunnerDatabase } from "../db/database.ts";
import { redactSensitiveText } from "../util/redact.ts";
import type { AgentSessionReport } from "./externalAgentSessions.ts";
import type { ContinuationStatus, ContinuationUpdate } from "./sessionContinuationTypes.ts";
import { bt } from "../i18n/text.ts";

export type ContinuationRow = {
  id: string; session_key: string; client_message_id: string; device_id: string; cwd: string; text: string;
  status: ContinuationStatus; reason: string; turn_seq: number; native_turn_id: string;
  native_prompt_seen: number; native_stop_seen: number; created_at: string; updated_at: string;
  /** 在等的那条 agent 原生授权（ApprovalPrompt JSON）；不在等时为空串。 */
  approval_json: string;
};
export const terminalContinuation = (status: string) => status === "completed" || status === "failed";
/** Core startup only, before serving requests; constructing a router/service never recovers work. */
export function recoverInterruptedSessionContinuations(db: RunnerDatabase, now = new Date()): number {
  return db.sqlite.run(
    "update external_agent_messages set status='failed',reason=?,approval_json='',updated_at=? where status not in ('completed','failed')",
    [bt("b.app.sessionContinuationStore.1"), now.toISOString()]
  ).changes;
}
export function continuationRow(db: RunnerDatabase, id: string) {
  return db.sqlite.query<ContinuationRow, [string]>("select * from external_agent_messages where id=?").get(id);
}
export function publicContinuation(row: ContinuationRow) {
  // 在等授权时带上 agent 给的选项，网页会话页直接作答。
  const approval = pendingContinuationApproval(row);
  return { message_id: row.id, client_message_id: row.client_message_id, status: row.status, ...(row.reason ? { reason: row.reason } : {}),
    // 没落成会话轮次的消息（如因电脑上 Codex 占着而没送进）只有这里能看到原文，带上好让人复制或改了重发。
    ...(row.turn_seq ? { turn_seq: row.turn_seq } : { text: row.text }),
    ...(approval ? { approval } : {}),
    created_at: row.created_at, updated_at: row.updated_at };
}

function ensureTurn(db: RunnerDatabase, row: ContinuationRow): number {
  if (row.turn_seq) return row.turn_seq;
  const seq = (latestDesktopTurn(db, row.session_key)?.seq ?? 0) + 1;
  insertDesktopTurn(db, row.session_key, seq, row.text, row.created_at);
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
    const approval = update.status !== "waiting_approval" ? "" : update.approval ? JSON.stringify(update.approval) : row.approval_json;
    if (update.status === row.status && !update.text && (!update.reason || update.reason === row.reason) && (!update.turn_id || update.turn_id === row.native_turn_id) && approval === row.approval_json) return;
    if (["delivered", "sending"].includes(update.status) && ["running", "waiting_approval"].includes(row.status)) return;
    if (update.status !== "sending" && update.status !== "failed") ensureTurn(db, row);
    if (update.status === "completed") {
      const existing = desktopTurns(db, row.session_key).find(turn => turn.seq === row.turn_seq);
      const text = redactSensitiveText(update.text?.trim() || existing?.assistant_text || "").slice(-16_000);
      finishDesktopTurn(db, row.session_key, row.turn_seq, text, at, update.turn_id || row.native_turn_id);
      db.sqlite.run("update external_agent_sessions set last_turn_at=?,updated_at=max(updated_at,?) where id=?", [at, at, row.session_key]);
    }
    db.sqlite.run("update external_agent_messages set status=?,reason=?,native_turn_id=coalesce(nullif(?,''),native_turn_id),approval_json=?,updated_at=? where id=?",
      [update.status, update.reason ?? "", update.turn_id ?? "", approval, at, row.id]);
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
    const latest = latestDesktopTurn(db, key);
    if (!row.turn_seq || latest?.seq !== row.turn_seq) continue;
    if (report.turn_id && row.native_turn_id && report.turn_id !== row.native_turn_id) continue;
    if (row.native_stop_seen) {
      const existing = desktopTurns(db, key).find(turn => turn.seq === row.turn_seq);
      if (existing?.assistant_text === redactSensitiveText((report.text ?? "").trim()).slice(-16_000)) return true;
      continue;
    }
    if (!row.native_prompt_seen && !report.turn_id) continue;
    finishDesktopTurn(db, key, row.turn_seq, redactSensitiveText((report.text ?? "").trim()).slice(-16_000), report.at, report.turn_id ?? row.native_turn_id);
    db.sqlite.run("update external_agent_messages set native_stop_seen=1 where id=?", [row.id]);
    // Completion is still confirmed by provider Stop + idle (or Codex terminal event).
    return true;
  }
  return false;
}

/** 续聊眼下在等的那条授权；已过期（agent 端到点会自动拒绝）的不再拿出来。 */
export function pendingContinuationApproval(row: Pick<ContinuationRow, "status" | "approval_json">, now = new Date()): ApprovalPrompt | null {
  if (row.status !== "waiting_approval" || !row.approval_json) return null;
  try {
    const value = JSON.parse(row.approval_json);
    if (!isApprovalPrompt(value)) return null;
    if (value.expires_at && Date.parse(value.expires_at) <= now.getTime()) return null;
    return value;
  } catch { return null; }
}
