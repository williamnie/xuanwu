import { openDatabase } from "../../db/database.ts";

export async function seedPruneDatabase(stateDir: string, count: number) {
  const database = await openDatabase({ stateDir });
  const db = database.sqlite, now = "2026-01-01T00:00:00Z";
  db.run(`insert into projects(id,name,cwd,created_at,updated_at) values('p','p','/tmp',?,?)`, [now, now]);
  database.transaction(() => {
    for (let i = 0; i < 200; i++) db.run(`insert into issues(project_id,title,status,priority,source_session_id,created_at,updated_at)
      values('p','t','done',0,'',?,?)`, [now, now]);
    db.run("insert into event_summary_projection_projects(project_ref,project_id) values(1,'p')");
    db.run("insert into event_summary_projection_runs(run_ref,run_id) values(1,'r')");
    db.run("insert into event_summary_projection_types(event_type_ref,event_type) values(1,'issue.log')");
    const insert = db.query("insert into issue_events(issue_id,type,payload,created_at) values(?,'issue.log',?,?)");
    const payload = db.query(`insert into event_summary_projection_payloads(payload_ref,payload_key,summary_payload,payload_codec)
      values(?,randomblob(16),?,0)`);
    const compact = db.query(`insert into event_summary_projection_compact(source_event_id,issue_id,project_ref,run_ref,
      event_type_ref,payload_ref,source_payload_bytes,source_sha256,event_created_at) values(?,?,1,1,1,?,1600,randomblob(32),?)`);
    const methods = ["item/started", "item/completed", "item/agentMessage/delta", "turn/completed", "item/commandExecution/outputDelta"];
    for (let i = 1; i <= count; i++) {
      const issue = 1 + ((i - 1) % 200);
      insert.run(issue, JSON.stringify({ raw_method: methods[(i - 1) % 5], text: "x".repeat(1600), status: "ok", payload: { item_type: "agentMessage" } }), now);
      payload.run(i, "y".repeat(400)); compact.run(i, issue, i, now);
    }
  })();
  return database;
}
