import type { SqlMigration } from "../migrations.ts";

type LegacyTurn = {
  session_key: string; seq: number; turn_id: string; user_text: string; assistant_text: string;
  prompted_at: string; finished_at: string; session_id: string; cwd: string; branch: string;
};

const sql = `
alter table agent_turns add column desktop_seq integer;
create unique index idx_agent_turns_desktop_seq on agent_turns(provider,session_id,desktop_seq)
  where origin='desktop_hook';
`;

export const desktopTurnSequenceMigration: SqlMigration = {
  id: "130_desktop_turn_sequence",
  sql,
  apply(db) {
    db.exec(sql);
    // Until this cutover the legacy table is authoritative for desktop Codex.
    // Refresh 129's copy, including writes/pruning since 129, retaining original seq
    // for external_agent_messages bindings. Core and Claude records are untouched.
    const rows = db.query<LegacyTurn, []>(`select t.*,
      substr(t.session_key,7) as session_id, coalesce(s.cwd,'') as cwd, coalesce(s.branch,'') as branch
      from external_agent_turns t left join external_agent_sessions s on s.id=t.session_key
      where t.session_key like 'codex:%' order by t.session_key,t.seq`).all();
    db.run("delete from agent_turns where provider='codex' and origin='desktop_hook'");
    const reserved = new Set(rows.map(row => `codex:${row.session_id}:${row.turn_id || row.seq}`));
    const used = new Set(db.query<{ id: string }, []>("select id from agent_turns").all().map(row => row.id));
    const insert = db.prepare(`insert into agent_turns
      (id,origin,provider,session_id,turn_id,cwd,branch,status,started_at,ended_at,duration_ms,user_text,final_message,desktop_seq)
      values(?,'desktop_hook','codex',?,?,?,?,?,?,?,?,?,?,?)`);
    for (const row of rows) {
      let id = `codex:${row.session_id}:${row.turn_id || row.seq}`;
      if (used.has(id)) {
        do { id += `:seq:${row.seq}`; } while (reserved.has(id) || used.has(id));
      }
      used.add(id);
      const elapsed = Date.parse(row.finished_at) - Date.parse(row.prompted_at);
      insert.run(id, row.session_id, row.turn_id, row.cwd, row.branch, row.finished_at ? "completed" : "running",
        row.prompted_at, row.finished_at, Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null,
        row.user_text, row.assistant_text, row.seq);
    }
  }
};
