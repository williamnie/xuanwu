import { expect, test } from "bun:test";
import { contactFixture, SH } from "../../http/pi/piContact.testFixture.ts";
import { createDeviceToken } from "../../http/app/deviceTokens.ts";
import { setAppPushActive } from "../../app/appPushRecipients.ts";
import { readContactSettings, writeContactSettings } from "../contact/contactSettings.ts";
import { writeUserSchedule } from "../contact/userSchedule.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";
import { listBrainEvents, recordBrainEvent } from "./brainLedger.ts";
import { raiseOwnerWaitingOnce } from "./ownerWaiting.ts";
import { createMatter, linkEntity, pendingMatterEvents } from "../matters/matterStore.ts";

useProcessTimeZone("Asia/Shanghai");
const setup = contactFixture("proactive-");
type Fixture = Awaited<ReturnType<typeof setup>>;

function ready(f: Fixture) {
  writeUserSchedule(f.db, { timezone: "Asia/Shanghai", work_start: "09:00", work_end: "19:00", workdays: [1, 2, 3, 4, 5] });
  const device = createDeviceToken(f.db, "phone");
  f.db.sqlite.run("update app_devices set push_token='fake' where id=?", [device.device.id]);
  setAppPushActive(f.db, true);
}


const appMessages = (f: Fixture) => f.db.sqlite.query<{ text: string }, []>("select text from app_messages").all().map(row => row.text);
const needsOwner = (f: Fixture, ref: string, at: Date) =>
  recordBrainEvent(f.db, { origin: "inbox_triage", kind: "proposal", subjectRef: ref, title: "要不要改部署脚本", importance: "needs_owner", now: at });

test("default settings are the confirmed ones and are adjustable", async () => {
  const f = await setup();
  expect(readContactSettings(f.db).proactive).toEqual({
    enabled: true, wait_minutes: 60, event_daily_limit: null, event_min_gap_minutes: null, midday_enabled: true, midday_at: "12:30"
  });
  writeContactSettings(f.db, { proactive: { wait_minutes: 15, midday_enabled: false } });
  expect(readContactSettings(f.db).proactive).toMatchObject({ wait_minutes: 15, midday_enabled: false, event_daily_limit: null });
  expect(() => writeContactSettings(f.db, { proactive: { wait_minutes: 1 } })).toThrow();
  expect(() => writeContactSettings(f.db, { proactive: { bogus: 1 } })).toThrow();
});

test("an item waiting past wait_minutes on a matter raises one owner_waiting event for the main pi; others are left to the brief", async () => {
  const f = await setup();
  ready(f);
  const now = new Date("2026-12-07T06:00:00Z");
  const old = new Date(now.getTime() - 2 * 3600_000);
  f.db.sqlite.run("insert into pi_action_proposals (id, origin, skill_run_id, source_item_ids_json, summary, actions_json, evidence_refs_json, status, created_at, updated_at) values ('p1','inbox','t','[]','改部署脚本','[]','[]','proposed',?,?)", [old.toISOString(), old.toISOString()]);
  const matter = createMatter(f.db, { title: "部署脚本", originKind: "inbox_proposal" });
  linkEntity(f.db, { matterId: matter.id, entityType: "pi_action_proposal", entityId: "p1", role: "origin" });
  needsOwner(f, "proposal:p1", old);
  needsOwner(f, "pi_action:a1", old);
  needsOwner(f, "proposal:p1-fresh", new Date(now.getTime() - 60_000));
  expect(raiseOwnerWaitingOnce(f.db, { now })).toMatchObject({ status: "raised", count: 1 });
  expect(raiseOwnerWaitingOnce(f.db, { now })).toMatchObject({ status: "skipped" });
  expect(pendingMatterEvents(f.db).map(event => [event.matter_id, event.kind])).toEqual([[matter.id, "owner_waiting"]]);
  expect(appMessages(f)).toEqual([]);
  writeContactSettings(f.db, { proactive: { ...readContactSettings(f.db).proactive, enabled: false } });
  expect(raiseOwnerWaitingOnce(f.db, { now }).reason).toBe("disabled");
});
