import type { Database } from "bun:sqlite";
import type { SqlMigration } from "../migrations.ts";

type LegacyTurn = {
  session_key: string; seq: number; turn_id: string; user_text: string; assistant_text: string;
  prompted_at: string; finished_at: string; provider: string; session_id: string; cwd: string; branch: string;
};

const sql = `
create table agent_turns (
  id text primary key not null,
  origin text not null check(origin in ('core_run', 'desktop_hook')),
  run_id text,
  attempt_id text,
  issue_id integer,
  provider text not null,
  session_id text not null,
  turn_id text not null,
  node_id text not null default '',
  cwd text not null default '',
  branch text not null default '',
  status text not null check(status in ('completed', 'failed', 'interrupted', 'running')),
  started_at text not null default '',
  ended_at text not null default '',
  duration_ms integer,
  user_text text not null default '',
  final_message text not null default '',
  commands_json text not null default '[]',
  files_changed_json text not null default '[]',
  usage_json text not null default '{}',
  error text not null default ''
);
create index idx_agent_turns_run on agent_turns(run_id);
create index idx_agent_turns_session on agent_turns(provider, session_id);
`;

export const agentTurnsMigration: SqlMigration = {
  id: "129_agent_turns",
  sql,
  apply(db) {
    db.exec(sql);
    backfillDesktopTurns(db);
  }
};

function baseId(row: LegacyTurn): string {
  return `${row.provider}:${row.session_id}:${row.turn_id || row.seq}`;
}

function backfillDesktopTurns(db: Database): void {
  // The session key is provider:session_id, including for orphaned legacy turns.
  const rows = db.query<LegacyTurn, []>(`select t.*,
    coalesce(s.agent, substr(t.session_key, 1, instr(t.session_key, ':') - 1)) as provider,
    coalesce(s.session_id, substr(t.session_key, instr(t.session_key, ':') + 1)) as session_id,
    coalesce(s.cwd, '') as cwd, coalesce(s.branch, '') as branch
    from external_agent_turns t left join external_agent_sessions s on s.id=t.session_key
    order by t.session_key, t.seq`).all();
  // Reserve every ordinary ID before allocating suffixes, including native IDs
  // that happen to look like a generated suffix. Original turn_id is always retained.
  const reserved = new Set(rows.map(baseId));
  const used = new Set<string>();
  const insert = db.prepare(`insert into agent_turns
    (id, origin, provider, session_id, turn_id, cwd, branch, status,
     started_at, ended_at, duration_ms, user_text, final_message)
    values (?, 'desktop_hook', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const row of rows) {
    let id = baseId(row);
    if (used.has(id)) {
      do { id += `:seq:${row.seq}`; } while (reserved.has(id) || used.has(id));
    }
    used.add(id);
    const elapsed = Date.parse(row.finished_at) - Date.parse(row.prompted_at);
    const duration = Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null;
    insert.run(id, row.provider, row.session_id, row.turn_id, row.cwd, row.branch,
      row.finished_at ? "completed" : "running", row.prompted_at, row.finished_at,
      duration, row.user_text, row.assistant_text);
  }
}
