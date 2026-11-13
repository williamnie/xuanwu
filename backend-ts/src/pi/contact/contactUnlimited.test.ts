import { expect, test } from "bun:test";
import { contactFixture, configure, ON_DUTY, OFF_DUTY, outbox } from "../../http/pi/piContact.testFixture.ts";
import { readContactSettings, writeContactSettings } from "./contactSettings.ts";
import { notifyUser } from "./notifyUserTool.ts";
import { sendContactMessage } from "./contactDelivery.ts";
import { writeUserSchedule } from "./userSchedule.ts";
import { runMigrations } from "../../db/migrations.ts";
import { migrations } from "../../db/schema/index.ts";
import { resumeDeferredOwnerNotifications } from "./deferredOwnerNotifications.ts";

const setup = contactFixture("contact-unlimited-");
const migrationID = "125_contact_unlimited";

test("GET defaults to unlimited and PUT round trips null and numeric limits", async () => {
  const f = await setup();
  expect((await f.call("/api/pi/contact/settings")).body.settings).toMatchObject({ daily_limit: null, urgent_per_day: null });
  for (const limits of [{ daily_limit: 5, urgent_per_day: 0 }, { daily_limit: null, urgent_per_day: null }, { daily_limit: 100, urgent_per_day: 3 }]) {
    const response = await f.call("/api/pi/contact/settings", { method: "PUT", json: limits });
    expect(response.status).toBe(200);
    expect((await f.call("/api/pi/contact/settings")).body.settings).toMatchObject(limits);
  }
  for (const limits of [{ daily_limit: 0 }, { daily_limit: 1001 }, { urgent_per_day: -1 }, { urgent_per_day: 51 }, { daily_limit: "100" }, { urgent_per_day: 1.5 }]) {
    expect((await f.call("/api/pi/contact/settings", { method: "PUT", json: limits })).status).toBe(400);
  }
});

test("default contact sends 200 ordinary messages and 10 urgent messages without rewriting or downgrade", async () => {
  const f = await setup(); configure(f);
  writeUserSchedule(f.db, { timezone: "Asia/Shanghai" });
  const ordinary = Array.from({ length: 200 }, (_, i) => notifyUser(f.db, { conversationID: "unlimited" }, { text: `消息 ${i}` }, `normal-${i}`, ON_DUTY));
  expect(ordinary.filter(result => result.status === "queued")).toHaveLength(200);
  expect(outbox(f).some(row => row.content.includes("今天先不发了"))).toBe(false);
  const urgent = Array.from({ length: 10 }, (_, i) => notifyUser(f.db, { conversationID: "unlimited" }, { text: "紧急消息", urgent: true }, `urgent-${i}`, OFF_DUTY));
  expect(urgent.every(result => result.status === "queued" && result.urgent && !result.downgraded)).toBe(true);
});

test("numeric caps still cap ordinary messages and downgrade urgent messages", async () => {
  const f = await setup(); configure(f, { daily_limit: 1, urgent_per_day: 1 });
  writeUserSchedule(f.db, { timezone: "Asia/Shanghai" });
  expect(notifyUser(f.db, {}, { text: "第一条" }, "one", ON_DUTY).status).toBe("queued");
  expect(outbox(f)[0]!.content).toBe("第一条");
  expect(notifyUser(f.db, {}, { text: "第二条" }, "two", ON_DUTY).status).toBe("capped");
  expect(notifyUser(f.db, {}, { text: "紧急", urgent: true }, "urgent-one", ON_DUTY).urgent).toBe(true);
  expect(notifyUser(f.db, {}, { text: "紧急", urgent: true }, "urgent-two", ON_DUTY)).toMatchObject({ urgent: false, downgraded: true, status: "capped" });
});

test("unlimited retains off duty holding and resumes deferred messages", async () => {
  const f = await setup(); configure(f);
  writeUserSchedule(f.db, { timezone: "Asia/Shanghai", workdays: [], morning_brief: null, evening_brief: null });
  expect(sendContactMessage(f.db, { kind: "pi_user_notice", text: "下班消息", idempotencyKey: "held", now: OFF_DUTY }).status).toBe("held");
  writeContactSettings(f.db, { daily_limit: null });
  expect(resumeDeferredOwnerNotifications(f.db, ON_DUTY)).toBe(1);
});

test("migration changes only old numeric defaults, once, and preserves other settings", async () => {
  const f = await setup();
  expect(migrations.some(m => m.id === migrationID)).toBe(true);
  for (const [daily, urgent, expectedDaily, expectedUrgent] of [[100, 3, null, null], [100, 7, null, 7], [12, 3, 12, null], [12, 0, 12, 0], [null, null, null, null]]) {
    const stored = { daily_limit: daily, urgent_per_day: urgent, channel: "telegram", chat_id: "owner", notify_pending: false, proactive: { enabled: false } };
    f.db.sqlite.run("insert or replace into app_preferences(key,value,updated_at) values(?,?,?)", ["pi.contact.settings", JSON.stringify(stored), "old"]);
    f.db.sqlite.run("delete from schema_migrations where id=?", [migrationID]);
    runMigrations(f.db.sqlite);
    const row = f.db.sqlite.query<{ value: string }, []>("select value from app_preferences where key='pi.contact.settings'").get()!;
    expect(JSON.parse(row.value)).toEqual({ ...stored, daily_limit: expectedDaily, urgent_per_day: expectedUrgent });
  }
  writeContactSettings(f.db, { daily_limit: 100, urgent_per_day: 3 });
  runMigrations(f.db.sqlite);
  expect(readContactSettings(f.db)).toMatchObject({ daily_limit: 100, urgent_per_day: 3 });
});
