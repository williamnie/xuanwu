import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { appDevicesMigration } from "./112_app_devices.ts";
import { appPushMigration } from "./114_app_push.ts";
import { appPushOfflineGraceMigration } from "./117_app_push_offline_grace.ts";

test("upgrade restores never-attempted foreground cards without replaying deliveries or unknown results", () => {
  const db = new Database(":memory:");
  try {
    db.exec(appDevicesMigration.sql + appPushMigration.sql);
    for (const [id, kind] of [["waiting", "decide"], ["delivered", "decide"], ["unknown", "decide"], ["agent_session:codex:1", "delivered"], ["agent_session:codex:gone", "absent"], ["running", "running"]]) {
      db.run("insert into app_push_cards values(?,?,?,0,?,0)", [id!,kind!,"revision",id!]);
    }
    db.run("insert into app_push_deliveries values('delivered','phone')");
    db.run("insert into app_push_audit(card_id,device_id,result,created_at) values('unknown','phone','UNKNOWN','2026-11-07T00:00:00Z')");
    db.exec(appPushOfflineGraceMigration.sql);
    expect(db.query("select id from app_push_cards where pending=1 order by id").all()).toEqual([{id:"agent_session:codex:1"},{id:"waiting"}]);
  } finally { db.close(); }
});
