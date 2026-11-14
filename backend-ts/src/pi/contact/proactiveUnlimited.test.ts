import { expect, test } from "bun:test";
import { contactFixture } from "../../http/pi/piContact.testFixture.ts";
import { readContactSettings, writeContactSettings } from "./contactSettings.ts";
import { runMigrations } from "../../db/migrations.ts";
import { migrations } from "../../db/schema/index.ts";

const setup = contactFixture("proactive-unlimited-");
const migrationID = "127_proactive_unlimited";

test("contact GET and PUT preserve unlimited, zero and numeric proactive limits", async () => {
  const f = await setup();
  expect((await f.call("/api/pi/contact/settings")).body.settings.proactive).toMatchObject({ event_daily_limit: null, event_min_gap_minutes: null });
  for (const proactive of [{ event_daily_limit: 12, event_min_gap_minutes: 30 }, { event_daily_limit: null, event_min_gap_minutes: null }, { event_daily_limit: 0, event_min_gap_minutes: 0 }]) {
    expect((await f.call("/api/pi/contact/settings", { method: "PUT", json: { proactive } })).status).toBe(200);
    expect((await f.call("/api/pi/contact/settings")).body.settings.proactive).toMatchObject(proactive);
  }
  for (const proactive of [{ event_daily_limit: -1 }, { event_daily_limit: 101 }, { event_daily_limit: "12" }, { event_min_gap_minutes: 721 }, { event_min_gap_minutes: 0.5 }]) {
    expect((await f.call("/api/pi/contact/settings", { method: "PUT", json: { proactive } })).status).toBe(400);
  }
});

test("migration converts each old default once and preserves custom values and unrelated settings", async () => {
  const f = await setup();
  expect(migrations.some(m => m.id === migrationID)).toBe(true);
  for (const [daily, gap, expectedDaily, expectedGap] of [[12, 30, null, null], [12, 5, null, 5], [7, 30, 7, null], [0, 0, 0, 0], [null, null, null, null]]) {
    const stored = { daily_limit: 7, proactive: { enabled: false, event_daily_limit: daily, event_min_gap_minutes: gap, wait_minutes: 15, midday_at: "13:30" } };
    f.db.sqlite.run("insert or replace into app_preferences(key,value,updated_at) values(?,?,?)", ["pi.contact.settings", JSON.stringify(stored), "old"]);
    f.db.sqlite.run("delete from schema_migrations where id=?", [migrationID]);
    runMigrations(f.db.sqlite);
    const row = f.db.sqlite.query<{ value: string }, []>("select value from app_preferences where key='pi.contact.settings'").get()!;
    expect(JSON.parse(row.value)).toEqual({ ...stored, proactive: { ...stored.proactive, event_daily_limit: expectedDaily, event_min_gap_minutes: expectedGap } });
  }
  writeContactSettings(f.db, { proactive: { event_daily_limit: 12, event_min_gap_minutes: 30 } });
  runMigrations(f.db.sqlite);
  expect(readContactSettings(f.db).proactive).toMatchObject({ event_daily_limit: 12, event_min_gap_minutes: 30 });
});
