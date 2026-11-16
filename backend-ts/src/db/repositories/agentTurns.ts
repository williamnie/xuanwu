import type { RunnerDatabase } from "../database.ts";

export type AgentTurn = {
  id: string;
  origin: "core_run" | "desktop_hook";
  run_id: string | null;
  attempt_id: string | null;
  issue_id: number | null;
  provider: string;
  session_id: string;
  turn_id: string;
  node_id: string;
  cwd: string;
  branch: string;
  status: "completed" | "failed" | "interrupted" | "running";
  started_at: string;
  ended_at: string;
  duration_ms: number | null;
  user_text: string;
  final_message: string;
  commands_json: string;
  files_changed_json: string;
  usage_json: string;
  error: string;
};

const columns = [
  "id", "origin", "run_id", "attempt_id", "issue_id", "provider", "session_id", "turn_id",
  "node_id", "cwd", "branch", "status", "started_at", "ended_at", "duration_ms", "user_text",
  "final_message", "commands_json", "files_changed_json", "usage_json", "error"
] as const;
const columnList = columns.join(", ");
const upsertSql = `insert into agent_turns (${columnList})
  values (${columns.map(() => "?").join(", ")})
  on conflict(id) do update set ${columns.slice(1).map(column => `${column}=excluded.${column}`).join(", ")}`;

/** Stores a complete snapshot. Caller-supplied IDs also support migrated collision IDs. */
export function upsertAgentTurn(db: RunnerDatabase, turn: AgentTurn): void {
  db.sqlite.run(upsertSql, columns.map(column => turn[column]));
}

// End-only desktop reports use ended_at. ID provides a stable tie-breaker.
const timeOrder = "coalesce(nullif(started_at, ''), ended_at)";

export function listAgentTurnsByRun(db: RunnerDatabase, runId: string): AgentTurn[] {
  return db.sqlite.query<AgentTurn, [string]>(`select ${columnList} from agent_turns
    where run_id=? order by ${timeOrder}, id`).all(runId);
}

export function listAgentTurnsBySession(db: RunnerDatabase, provider: string, sessionId: string): AgentTurn[] {
  return db.sqlite.query<AgentTurn, [string, string]>(`select ${columnList} from agent_turns
    where provider=? and session_id=? order by ${timeOrder}, id`).all(provider, sessionId);
}

export function getLastAgentTurnBySession(db: RunnerDatabase, provider: string, sessionId: string): AgentTurn | null {
  return db.sqlite.query<AgentTurn, [string, string]>(`select ${columnList} from agent_turns
    where provider=? and session_id=? order by ${timeOrder} desc, id desc limit 1`).get(provider, sessionId);
}
