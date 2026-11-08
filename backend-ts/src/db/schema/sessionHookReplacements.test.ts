import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { appDevicesMigration } from "./112_app_devices.ts";
import { externalAgentSessionsMigration } from "./115_external_agent_sessions.ts";
import { sessionHookReplacementsMigration } from "./119_session_hook_replacements.ts";

test("119 adds empty replacement provenance without guessing historical rotations", () => {
  const db = new Database(":memory:");
  try {
    db.exec(appDevicesMigration.sql + externalAgentSessionsMigration.sql);
    for (const id of ["legacy-test-id", "session-hook:local:replacement-test"]) {
      db.run("insert into app_devices(id,name,token_hash,created_at,scope) values(?,'same machine name',?,'now','agent_report')", [id,id]);
    }
    db.run("update app_devices set revoked_at='revoked' where id='legacy-test-id'");
    db.run("insert into external_agent_sessions(id,agent,session_id,device_id,updated_at) values('codex:old','codex','old','legacy-test-id','now')");
    db.exec(sessionHookReplacementsMigration.sql);
    expect(db.query("select replaced_by from app_devices").all()).toEqual([{replaced_by:""},{replaced_by:""}]);
    expect(db.query("select device_id from external_agent_sessions").get()).toEqual({device_id:"legacy-test-id"});
  } finally { db.close(); }
});
