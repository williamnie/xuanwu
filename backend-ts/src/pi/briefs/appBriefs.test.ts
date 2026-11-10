import { expect, test } from "bun:test";
import { contactFixture, configure, SH } from "../../http/pi/piContact.testFixture.ts";
import { createDeviceToken } from "../../http/app/deviceTokens.ts";
import { writeUserSchedule } from "../contact/userSchedule.ts";
import { createBrief, listBriefs, runBriefSchedulerOnce, morningBriefSentOn } from "./briefs.ts";
import { readUserSchedule } from "../contact/userSchedule.ts";
import { flushAppPush, startAppPush } from "../../app/appPush.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { FcmClient, pushMessage } from "../../app/fcm.ts";

import { useProcessTimeZone } from "../../testing/timeZone.ts";
useProcessTimeZone("Asia/Shanghai");

const setup = contactFixture("app-brief-");
const now = SH("2026-11-02T08:45:00");
const write = async () => "这段时间没有新的事。";
type Fixture = Awaited<ReturnType<typeof setup>>;

function phone(f: Fixture) {
  const device = createDeviceToken(f.db, "phone");
  f.db.sqlite.run("update app_devices set push_token='fake' where id=?", [device.device.id]);
  const sent: ReturnType<typeof pushMessage>[] = [];
  class Sender extends FcmClient {
    override async send(...args: Parameters<FcmClient["send"]>) {
      sent.push(pushMessage(...args)); return "OK" as const;
    }
  }
  const sender = new Sender("unused");
  const readPage = () => projectAppFeed(f.db, now).page;
  startAppPush(f.db, { readPage, readFreshPage: readPage, readCachedPage: readPage, subscribe: () => () => {} }, undefined, sender);
  return { sender, sent, device };
}
function schedule(f: Fixture) {
  writeUserSchedule(f.db, { morning_brief: "08:45", evening_brief: "19:15", off_duty: { hold_notices: false } });
}

test("App-only scheduled brief reaches feed and generic push once, including concurrent slot creation", async () => {
  const f = await setup(); schedule(f);
  const { sender, sent } = phone(f);
  expect(await runBriefSchedulerOnce(f.db, { now, write })).toEqual({ sent: ["morning"] });
  const brief = listBriefs(f.db)[0]!;
  expect(brief.delivery_status).toBe("app_delivered");
  expect(projectAppFeed(f.db, now).page.items.some(item => item.type === "brief" && item.brief_id === brief.id)).toBe(true);
  await flushAppPush(f.db, sender, now);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.message.notification).toEqual({ title: "你的简报已准备好" });
  expect(JSON.stringify(sent)).not.toContain(brief.body);
  expect(sent[0]!.message.data.card_id).toBe(`brief:${brief.id}`);
  expect(await runBriefSchedulerOnce(f.db, { now, write })).toEqual({ sent: [] });
  const again = await Promise.all([createBrief(f.db, { kind: "morning", now, write }), createBrief(f.db, { kind: "morning", now, write })]);
  expect(again.map(item => item.id)).toEqual([brief.id, brief.id]);
  await flushAppPush(f.db, sender, new Date(now.getTime() + 60_000));
  expect(sent).toHaveLength(1);
  expect(listBriefs(f.db)).toHaveLength(1);
  expect(morningBriefSentOn(f.db, readUserSchedule(f.db), now)).toBe(true);
});

test("without an eligible App device or contact route no scheduled brief is generated", async () => {
  const f = await setup(); schedule(f);
  expect(await runBriefSchedulerOnce(f.db, { now, write })).toEqual({ sent: [] });
  const unconfigured = createDeviceToken(f.db, "no-sender");
  f.db.sqlite.run("update app_devices set push_token='cold' where id=?", [unconfigured.device.id]);
  expect(await runBriefSchedulerOnce(f.db, { now, write })).toEqual({ sent: [] });
  f.db.sqlite.run("update app_devices set push_token='' where id=?", [unconfigured.device.id]);
  const { device } = phone(f);
  f.db.sqlite.run("update app_devices set revoked_at=? where id=?", [now.toISOString(), device.device.id]);
  expect(await runBriefSchedulerOnce(f.db, { now, write })).toEqual({ sent: [] });
  expect(listBriefs(f.db)).toHaveLength(0);
});

test("contact channel retains existing queued delivery and does not add a brief push", async () => {
  const f = await setup(); schedule(f); configure(f);
  const { sender, sent } = phone(f);
  expect(await runBriefSchedulerOnce(f.db, { now, write })).toEqual({ sent: ["morning"] });
  expect(listBriefs(f.db)[0]!.delivery_status).toBe("queued");
  await flushAppPush(f.db, sender, now);
  expect(sent).toHaveLength(0);
});

test("evening App brief respects quiet hours, retries delivery and cancels when read", async () => {
  const f = await setup(); schedule(f);
  const { sender, sent } = phone(f);
  writeUserSchedule(f.db, { off_duty: { hold_notices: true } });
  const evening = SH("2026-11-02T19:15:00");
  expect(await runBriefSchedulerOnce(f.db, { now: evening, write })).toEqual({ sent: ["evening"] });
  await flushAppPush(f.db, sender, evening);
  expect(sent).toHaveLength(0);
  writeUserSchedule(f.db, { off_duty: { hold_notices: false } });
  let attempts = 0;
  const retry = { send: async () => { attempts++; return "UNAVAILABLE" as const; } };
  await flushAppPush(f.db, retry, evening);
  expect(attempts).toBe(1);
  await flushAppPush(f.db, sender, new Date(evening.getTime() + 61_000));
  expect(sent).toHaveLength(1);
  const nextDay = SH("2026-11-03T08:45:00");
  await runBriefSchedulerOnce(f.db, { now: nextDay, write });
  const brief = listBriefs(f.db)[0]!;
  const { markBriefRead } = await import("./briefs.ts");
  markBriefRead(f.db, brief.id, nextDay);
  await flushAppPush(f.db, sender, nextDay);
  expect(sent).toHaveLength(1);
});

test("App slot ownership survives a newer undelivered brief and token removal", async () => {
  const f = await setup(); schedule(f);
  const { device, sender, sent } = phone(f);
  const first = await createBrief(f.db, { kind: "morning", now, write });
  await createBrief(f.db, { kind: "morning", now: SH("2026-11-03T08:45:00"), write, deliver: false });
  expect(listBriefs(f.db)).toHaveLength(2);
  expect((await createBrief(f.db, { kind: "morning", now, write })).id).toBe(first.id);
  f.db.sqlite.run("update app_devices set push_token='' where id=?", [device.device.id]);
  expect(await runBriefSchedulerOnce(f.db, { now: SH("2026-11-03T08:45:00"), write })).toEqual({ sent: [] });
  await flushAppPush(f.db, sender, now);
  expect(sent).toHaveLength(0);
});
