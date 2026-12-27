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
  let health: "healthy" | "fault" = "healthy", cacheAt: number | undefined, fail = false;
  const b = lab = await bench(clock => ({ packages: [{
    id: "fixture", actions: [],
    watchSources: () => [{ key: sourceKey, label: "假状态页", actors: [{ key: actorKey, label: "状态检查" }],
      async read() {
        const now = clock.now();
        readAt.push(now);
        if (fail) throw new Error("fixture offline");
        return { sourceKey, records: [{ sourceKey, sourceId: `sample-${now}`, objectKey, actorKey,
          occurredAt: cacheAt ?? now, evidenceRef: `假观测 ${now}`, text: "按期检查", health, verified: true, targetVersion: "B" }],
          through: cacheAt ?? now, nextCursor: null, coverage: cacheAt === undefined ? "complete" : "partial" };
      },
    }],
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
  return { b, readAt, start, detail, check, set: (value: typeof health, cached?: number) => { health = value; cacheAt = cached; }, fail: (value: boolean) => { fail = value; } };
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
