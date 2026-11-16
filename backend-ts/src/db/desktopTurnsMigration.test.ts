import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { runMigrations } from "./migrations.ts";
import { migrations } from "./schema/index.ts";

test("desktop cutover preserves seq gaps and refreshes legacy writes after migration 129 without touching core or Claude", () => {
  const db = new Database(":memory:");
  try {
    runMigrations(db, migrations.filter(m => m.id < "129"));
    db.run(`insert into external_agent_sessions(id,agent,session_id,device_id,cwd,updated_at)
      values('codex:s','codex','s','session-hook:local:test','/repo','now')`);
    for (const [seq, id] of [[7, 'same'], [9, 'same'], [11, 'same:seq:9']] as const) {
      db.run(`insert into external_agent_turns(session_key,seq,turn_id,user_text) values('codex:s',?,?,?)`, [seq, id, `prompt ${seq}`]);
    }
    runMigrations(db, migrations.filter(m => m.id <= "129_agent_turns"));
    db.run("update external_agent_turns set assistant_text='finished later',finished_at='2026-11-16T00:01:00Z' where seq=9");
    db.run("insert into external_agent_turns(session_key,seq,user_text) values('codex:s',12,'new after 129')");
    db.run(`insert into agent_turns(id,origin,provider,session_id,turn_id,status) values('core','core_run','codex','s','same','completed')`);
    db.run(`insert into external_agent_turns(session_key,seq,user_text) values('claude:s',1,'claude')`);
    const old = db.query("select * from external_agent_turns order by session_key,seq").all();
    runMigrations(db);
    expect(db.query("select desktop_seq,final_message from agent_turns where provider='codex' and origin='desktop_hook' order by desktop_seq").all())
      .toEqual([{ desktop_seq: 7, final_message: '' }, { desktop_seq: 9, final_message: 'finished later' }, { desktop_seq: 11, final_message: '' }, { desktop_seq: 12, final_message: '' }]);
    expect(db.query("select * from external_agent_turns order by session_key,seq").all()).toEqual(old);
    expect(db.query("select id from agent_turns where origin='core_run'").all()).toEqual([{ id: 'core' }]);
    runMigrations(db);
    expect(db.query("select count(*) n from agent_turns").get()).toEqual({ n: 5 });
  } finally { db.close(); }
});
