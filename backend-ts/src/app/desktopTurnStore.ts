import type { RunnerDatabase } from "../db/database.ts";
import { sessionOwner } from "./sessionContinuationTypes.ts";

export type DesktopTurn = { seq: number; user_text: string; assistant_text: string; prompted_at: string; finished_at: string };
const codex = (key: string) => key.startsWith("codex:");
const fields = "desktop_seq as seq,user_text,final_message as assistant_text,started_at as prompted_at,ended_at as finished_at";
const scope = "provider='codex' and origin='desktop_hook' and session_id=?";

export function desktopTurns(db: RunnerDatabase, key: string): DesktopTurn[] {
  return codex(key)
    ? db.sqlite.query<DesktopTurn, [string]>(`select ${fields} from agent_turns where ${scope} order by desktop_seq`).all(key.slice(6))
    : db.sqlite.query<DesktopTurn, [string]>("select * from external_agent_turns where session_key=? order by seq").all(key);
}
export function latestDesktopTurn(db: RunnerDatabase, key: string): DesktopTurn | null {
  return codex(key)
    ? db.sqlite.query<DesktopTurn, [string]>(`select ${fields} from agent_turns where ${scope} order by desktop_seq desc limit 1`).get(key.slice(6))
    : db.sqlite.query<DesktopTurn, [string]>("select * from external_agent_turns where session_key=? order by seq desc limit 1").get(key);
}
export function insertDesktopTurn(db: RunnerDatabase, key: string, seq: number, user = "", start = "", reply = "", end = "", turnId = ""): void {
  if (!codex(key)) {
    db.sqlite.run("insert into external_agent_turns(session_key,seq,user_text,prompted_at,assistant_text,finished_at,turn_id) values(?,?,?,?,?,?,?)", [key, seq, user, start, reply, end, turnId]);
    return;
  }
  const session = db.sqlite.query<{ cwd: string; branch: string; device_id: string }, [string]>("select cwd,branch,device_id from external_agent_sessions where id=?").get(key);
  const owner = sessionOwner(session?.device_id ?? "");
  let id = `${key}:${turnId || seq}`;
  while (db.sqlite.query("select 1 from agent_turns where id=?").get(id)) id += `:seq:${seq}`;
  db.sqlite.run(`insert into agent_turns(id,origin,provider,session_id,turn_id,node_id,cwd,branch,status,started_at,ended_at,user_text,final_message,desktop_seq)
    values(?,'desktop_hook','codex',?,?,?,?,?,?,?,?,?,?,?)`,
    [id, key.slice(6), turnId, owner && owner !== "local" ? owner : "", session?.cwd ?? "", session?.branch ?? "", end ? "completed" : "running", start, end, user, reply, seq]);
}
export function finishDesktopTurn(db: RunnerDatabase, key: string, seq: number, text: string, at: string, turnId: string): void {
  if (!codex(key)) {
    db.sqlite.run("update external_agent_turns set assistant_text=?,finished_at=?,turn_id=? where session_key=? and seq=?", [text, at, turnId, key, seq]);
    return;
  }
  const row = db.sqlite.query<{ id: string; started_at: string }, [string, number]>(`select id,started_at from agent_turns where ${scope} and desktop_seq=?`).get(key.slice(6), seq);
  if (!row) return;
  const elapsed = Date.parse(at) - Date.parse(row.started_at);
  let id = `${key}:${turnId || seq}`;
  while (db.sqlite.query("select 1 from agent_turns where id=? and id<>?").get(id, row.id)) id += `:seq:${seq}`;
  db.sqlite.run(`update agent_turns set id=?,final_message=?,ended_at=?,turn_id=?,status='completed',duration_ms=? where id=? and origin='desktop_hook'`,
    [id, text, at, turnId, Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null, row.id]);
}
export function pruneDesktopTurns(db: RunnerDatabase, key: string, keep: number, cutoff: string): void {
  if (codex(key)) {
    db.sqlite.run(`delete from agent_turns where ${scope} and desktop_seq <=
      (select max(desktop_seq) from agent_turns where ${scope}) - ?`, [key.slice(6), key.slice(6), keep]);
  } else {
    db.sqlite.run("delete from external_agent_turns where session_key=? and seq <= (select max(seq) from external_agent_turns where session_key=?) - ?", [key, key, keep]);
  }
  db.sqlite.run(`delete from agent_turns where provider='codex' and origin='desktop_hook' and session_id in
    (select session_id from external_agent_sessions where agent='codex' and updated_at < ?)`, [cutoff]);
  db.sqlite.run(`delete from external_agent_turns where session_key in
    (select id from external_agent_sessions where agent<>'codex' and updated_at < ?)`, [cutoff]);
}
