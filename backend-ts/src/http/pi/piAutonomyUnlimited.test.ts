import { expect, test } from "bun:test";
import { autonomyFixture } from "./piInboxAutonomy.testFixture.ts";
import { decideInboxAutonomy } from "../../pi/actions/inboxAutonomy.ts";
import { readInboxAutonomySettings, writeInboxAutonomySettings, INBOX_AUTONOMY_SETTINGS_KEY } from "../../pi/actions/inboxAutonomySettings.ts";
import { runMigrations } from "../../db/migrations.ts";

const setup = autonomyFixture("autonomy-unlimited-");
const endpoint = "/api/pi/autonomy/settings";

test("default cap allows the 31st issue, numeric caps retain boundaries", async () => {
  const { db } = await setup();
  const decision = (count: number) => decideInboxAutonomy({ action_type: "issue.create", risk: "low", texts: ["修复导出按钮"], project_ready: true }, {
    settings: readInboxAutonomySettings(db), auto_runs_today: count, rules: { chat: null, person: null, source: null }
  });
  expect(decision(30).result).toBe("auto");
  writeInboxAutonomySettings(db, { daily_cap: 5 });
  expect(decision(4).result).toBe("auto");
  expect(decision(5).reason).toBe("daily_cap_reached");
  writeInboxAutonomySettings(db, { daily_cap: 0 });
  expect(decision(0).reason).toBe("daily_cap_reached");
});

test("GET defaults to null and PUT persists null, zero and numeric bounds", async () => {
  const f = await setup();
  expect((await f.call(endpoint)).body.daily_cap).toBeNull();
  for (const daily_cap of [5, null, 0, 1000, 30]) {
    const response = await f.call(endpoint, { method: "PUT", json: { daily_cap } });
    expect(response.status).toBe(200);
    expect(response.body.daily_cap).toBe(daily_cap);
    expect((await f.call(endpoint)).body.daily_cap).toBe(daily_cap);
  }
  for (const daily_cap of [-1, 1001, 1.5, "5", false]) {
    expect((await f.call(endpoint, { method: "PUT", json: { daily_cap } })).status).toBe(400);
  }
});

test("migration converts only the old default once and preserves other settings", async () => {
  const { db } = await setup();
  for (const cap of [30, 5, 0, null]) {
    const stored = { enabled: false, daily_cap: cap, suggest_streak: 8 };
    db.sqlite.run("insert or replace into app_preferences (key, value, updated_at) values (?, ?, ?)", [INBOX_AUTONOMY_SETTINGS_KEY, JSON.stringify(stored), "2026-01-01"]);
    db.sqlite.run("delete from schema_migrations where id='126_inbox_autonomy_unlimited'");
    runMigrations(db.sqlite);
    const row = db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(INBOX_AUTONOMY_SETTINGS_KEY)!;
    expect(JSON.parse(row.value)).toEqual({ ...stored, daily_cap: cap === 30 ? null : cap });
  }
  writeInboxAutonomySettings(db, { daily_cap: 30 });
  runMigrations(db.sqlite);
  expect(readInboxAutonomySettings(db).daily_cap).toBe(30);
});
