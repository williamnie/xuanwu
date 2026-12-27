import { afterEach, expect, test } from "bun:test";
import { DAY } from "../clock.ts";
import { bench, type Bench } from "../exam/bench.ts";
import { readSubjects, writeSubject } from "../subjectRoutes.ts";
import { buildTools } from "../tools.ts";
import { dayAt, localInstant } from "./time.ts";

let lab: Bench | undefined;
afterEach(() => { lab?.dispose(); lab = undefined; });
const sourceKey = "fixture:status", actorKey = "fixture:monitor", objectKey = "service-a";
const owner = { actor: "browser:fixture", current: () => true };

async function open() {
  const readAt: number[] = [];
  type Health = "healthy" | "fault";
  let health: Health = "healthy", cacheAt: number | undefined, fail = false;
  const mirrorKey = "fixture:mirror";
  let mirrorHealth: Health | undefined, mirrorOffline = false;
  let held: Promise<void> | undefined;
  const b = lab = await bench(clock => ({ packages: [{
    id: "fixture", actions: [],
    watchSources: () => [{ key: sourceKey, label: "假状态页", actors: [{ key: actorKey, label: "状态检查" }],
      async read() {
        const now = clock.now();
        readAt.push(now);
        if (held) await held;
        if (fail) throw new Error("fixture offline");
        return { sourceKey, records: [{ sourceKey, sourceId: `sample-${now}`, objectKey, actorKey,
          occurredAt: cacheAt ?? now, evidenceRef: `假观测 ${now}`, text: "按期检查", health, verified: true, targetVersion: "B" }],
          through: cacheAt ?? now, nextCursor: null, coverage: cacheAt === undefined ? "complete" : "partial" };
      },
    }, ...(mirrorHealth === undefined || mirrorOffline ? [] : [{ key: mirrorKey, label: "假备用状态页", actors: [{ key: actorKey, label: "状态检查" }],
      async read() {
        const now = clock.now();
        return { sourceKey: mirrorKey, records: [{ sourceKey: mirrorKey, sourceId: `mirror-${now}`, objectKey, actorKey, occurredAt: now,
          evidenceRef: `备用观测 ${now}`, text: "按期检查", health: mirrorHealth, verified: true, targetVersion: "B" }],
          through: now, nextCursor: null, coverage: "complete" as const };
      },
    }])],
  }] }));
  const start = async (mode: "ongoing" | "periodic", options: object = {}) => {
    await b.turn("owner", "持续看这个状态，只按确认结果记下，别对外操作。");
    const response = await buildTools(b.core).find(tool => tool.name === "watch_followup")!.execute("fixture", {
      mode, title: "持续跟进", waitingFor: "状态检查", sourceKeys: [sourceKey], objectKey, targetVersion: "B",
      criteria: [{ id: "check", label: "检查通过", actorKey, accepted: ["按期检查"] }],
      finishWhen: "由我停止", ...options,
    } as never, undefined, undefined, undefined as never);
    b.end();
    expect((response.content[0] as { text: string }).text).toMatch(/T\d+/);
    return Number(/T(\d+)/.exec((response.content[0] as { text: string }).text)![1]);
  };
  const detail = async (id: number) => (await readSubjects(b.core, "subjects", new URL(`http://localhost/api/subjects?view=watch&key=todo:${id}`), owner)).json();
  let request = 0;
  const check = async (id: number) => {
    const { version } = await detail(id);
    return writeSubject(b.core, { op: "checkNow", subjectKey: `todo:${id}`, version, requestId: `manual-watch-${++request}` }, owner);
  };
  return { b, readAt, start, detail, check, set: (value: Health, cached?: number) => { health = value; cacheAt = cached; },
    mirrorKey, mirror: (value: Health) => { mirrorHealth = value; }, mirrorOffline: (value: boolean) => { mirrorOffline = value; },
    fail: (value: boolean) => { fail = value; }, hold: (value?: Promise<void>) => { held = value; } };
}

test("故障只提一次，旧缓存和失败不当恢复，恢复后再故障会再提一次", async () => {
  const { b, start, check, set, fail, detail } = await open();
  const id = await start("ongoing", { health: { actorKey } });
  const sample = async () => { await b.pass(1); expect((await check(id)).status).toBe(200); await b.settle(); };
  const alerts = () => b.core.store.all("select text from conversation where channel='持续观察' and text like '%故障%'");
  await sample();
  set("fault"); await sample(); await sample();
  expect(alerts()).toHaveLength(1);
  const last = (await detail(id)).summary.lastSuccessAt;
  set("healthy", last - 1000); await sample();
  expect((await detail(id)).summary.lastSuccessAt).toBe(last);
  fail(true); await sample();
  expect((await detail(id)).summary.unavailableReason).toContain("没能查全");
  fail(false); set("fault"); await sample();
  expect(alerts()).toHaveLength(1);
  set("healthy"); await sample();
  await b.reboot();
  set("fault"); await sample();
  expect(alerts()).toHaveLength(2);
  expect((await detail(id)).state).toBe("open");
  await b.core.pressStop(`T${id}`);
  await b.pass(86_400);
  expect(alerts()).toHaveLength(2);
  expect(b.core.store.get("select count(*) n from grants")!.n).toBe(0);
});

test("多个已授权来源状态冲突不当成故障或恢复，保留两处证据", async () => {
  const { b, start, check, set, mirror, mirrorOffline, mirrorKey, detail } = await open();
  mirror("healthy");
  const id = await start("ongoing", { health: { actorKey }, sourceKeys: [sourceKey, mirrorKey] });
  const sample = async () => { await b.pass(1); expect((await check(id)).status).toBe(200); await b.settle(); };
  const alerts = () => b.core.store.all("select text from conversation where channel='持续观察' and text like '%核实到故障%'");
  set("fault"); await sample();
  expect(alerts()).toHaveLength(0);
  expect((await detail(id)).summary.lastObservation).toContain("状态有冲突");
  expect(b.core.store.all("select source_key from todo_events where todo=? and fact_key like 'uncertain/%' order by source_key", id))
    .toEqual([{ source_key: mirrorKey }, { source_key: sourceKey }]);
  mirror("fault"); await sample();
  expect(alerts()).toHaveLength(1);
  set("healthy"); await sample();
  expect((await detail(id)).health).toBe("fault");
  mirrorOffline(true); await sample();
  expect((await detail(id)).health).toBe("fault");
  mirrorOffline(false);
  set("fault"); await sample();
  expect(alerts()).toHaveLength(1);
  mirror("healthy"); set("healthy"); await sample();
  mirror("fault"); set("fault"); await sample();
  expect(alerts()).toHaveLength(2);
});

test("按时区跨三周都各查一次，跨期离线只报漏期，下一期仍然排着", async () => {
  const { b, start, readAt, detail, check } = await open();
  const zone = "America/New_York", firstDay = "2027-03-12";
  const id = await start("periodic", { period: { repeat: "weekly", firstDay, at: "16:00", zone } });
  for (const day of ["2027-03-12", "2027-03-19", "2027-03-26"]) {
    const due = localInstant(day, "16:00", zone);
    b.clock.set(due);
    b.core.tick();
    b.core.tick();
    await b.settle();
    expect((await detail(id)).periodKey).toBe(day);
  }
  expect(readAt.map(at => dayAt(at, zone))).toEqual(["2027-03-12", "2027-03-19", "2027-03-26"]);
  expect(b.core.store.get("select count(*) n from watch_periods where completed_at is not null")!.n).toBe(3);
  expect((await detail(id)).state).toBe("open");
  await b.reboot(17 * DAY / 1000);
  expect(readAt).toHaveLength(3);
  expect(b.core.store.all("select text from conversation where channel='周期跟进' and text like '%错过%'")).toHaveLength(1);
  expect((await detail(id)).summary.nextAt).toBe(localInstant("2027-04-16", "16:00", zone));
  expect((await check(id)).status).toBe(200);
  expect((await detail(id)).summary.nextAt).toBe(localInstant("2027-04-16", "16:00", zone));
  expect(b.core.store.get("select count(*) n from grants")!.n).toBe(0);
});

test("停过的观察只按主人新交代恢复，停用期间的旧消息不能补触发", async () => {
  const { b, start, set, check, detail } = await open();
  const id = await start("ongoing", { health: { actorKey } });
  await b.core.pressStop(`T${id}`);
  const offlineAt = b.clock.now() + 1000;
  await b.pass(20);
  const resume = async (from: "owner" | "other") => {
    await b.turn(from, `继续 T${id} 的观察`);
    const reply = await buildTools(b.core).find(tool => tool.name === "resume")!.execute("resume-watch", { id: `T${id}` } as never, undefined, undefined, undefined as never);
    b.end();
    return (reply.content[0] as { text: string }).text;
  };
  expect(await resume("other")).toContain("只有主人");
  expect((await detail(id)).state).toBe("stopped");
  expect(await resume("owner")).toContain(`T${id}`);
  expect((await detail(id)).state).toBe("open");
  set("fault", offlineAt);
  expect((await check(id)).status).toBe(200);
  await b.settle();
  expect((await detail(id)).health).toBeUndefined();
  await b.pass(10);
  set("fault");
  await check(id);
  await b.settle();
  expect((await detail(id)).health).toBe("fault");
  expect(b.core.store.all("select * from conversation where channel='持续观察'")).toHaveLength(1);
});

test("没有可授权的来源时，可以按原时刻只提醒一次", async () => {
  const b = lab = await bench({ packages: [] });
  await b.turn("owner", "看不到那个群就下午提醒我自己问一次。");
  const result = await buildTools(b.core).find(tool => tool.name === "watch_followup")!.execute("remind", {
    mode: "reminder", title: "自己问群进度", waitingFor: "你自己去群里问", sourceKeys: [], criteria: [], objectKey: "unavailable-group",
    reportBy: b.clock.now() + 60_000, finishWhen: "提醒一次",
  } as never, undefined, undefined, undefined as never);
  const id = Number(/T(\d+)/.exec((result.content[0] as { text: string }).text)![1]);
  b.end();
  await b.reboot(80);
  expect(b.core.store.get("select state from todos where id=?", id)?.state).toBe("done");
  expect(b.core.store.all("select text from conversation where channel='承诺报告'")).toEqual([{ text: expect.stringContaining("只能提醒") }]);
  expect(b.core.store.all("select * from todo_sources")).toHaveLength(0);
});

test("上一期迟到的页面不能盖住下一期，本期仍会自己查", async () => {
  const { b, start, readAt, hold } = await open();
  const zone = "America/New_York";
  const id = await start("periodic", { period: { repeat: "weekly", firstDay: "2027-03-12", at: "16:00", zone } });
  const slow = Promise.withResolvers<void>();
  hold(slow.promise);
  b.clock.set(localInstant("2027-03-12", "16:00", zone));
  b.core.tick();
  expect(readAt).toHaveLength(1);
  b.clock.set(localInstant("2027-03-19", "16:00", zone));
  b.core.tick();
  hold();
  slow.resolve();
  await b.settle();
  expect(readAt).toHaveLength(2);
  expect(b.core.store.all("select period,completed_at from watch_periods where todo=? order by period", id)).toEqual([
    { period: "2027-03-12", completed_at: null }, { period: "2027-03-19", completed_at: b.clock.now() },
  ]);
});

test("每件事单独设补查频率，只有主人能改，重启和手查不顺延报告", async () => {
  const { b, start, readAt, detail, check } = await open();
  const reportBy = b.clock.now() + 4 * 60 * 60_000;
  const id = await start("ongoing", { health: { actorKey }, reportBy, intervalMinutes: 45 });
  expect((await detail(id)).summary.nextAt).toBe(b.clock.now() + 45 * 60_000);
  await b.pass(30 * 60);
  expect(readAt).toHaveLength(0);
  const change = async (from: "owner" | "other", minutes: number) => {
    await b.turn(from, `把 T${id} 改成每 ${minutes} 分钟查`);
    const answer = await buildTools(b.core).find(tool => tool.name === "set_watch_interval")!.execute("change-watch",
      { id: `T${id}`, minutes } as never, undefined, undefined, undefined as never);
    b.end();
    return (answer.content[0] as { text: string }).text;
  };
  expect(await change("other", 25)).toContain("主人");
  expect(await change("owner", 5)).toContain("10");
  expect(await change("owner", 25)).toContain("25");
  const due = b.clock.now() + 25 * 60_000;
  await b.reboot(60);
  await check(id);
  await b.settle();
  expect((await detail(id)).summary).toMatchObject({ nextAt: due, reportBy, intervalMinutes: 25 });
  await b.pass(24 * 60);
  await b.settle();
  expect(readAt).toHaveLength(2);
  expect((await detail(id)).summary.nextAt).toBe(due + 25 * 60_000);
});
