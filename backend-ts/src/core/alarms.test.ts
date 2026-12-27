import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage as say, fauxToolCall as call, type FauxResponseStep } from "@earendil-works/pi-ai";
import { type Bench, bench } from "./exam/bench.ts";
import { fauxBrain } from "./exam/faux.ts";
import { rig, type Rig } from "./exam/sim.ts";
import { dayKey, stamp } from "./clock.ts";

let b: Bench | undefined, open: Rig | undefined;
afterEach(() => { b?.dispose(); open?.dispose(); b = open = undefined; });
const at = (text: string) => new Date(text).getTime();
const next = () => stamp(b!.core.alarms.nextAt()!);

for (const [first, days] of [
  ["2027-12-31T09:00", ["2028-01-31", "2028-02-29", "2028-03-31", "2028-04-30"]],
  ["2027-12-30T09:00", ["2028-01-30", "2028-02-29", "2028-03-30", "2028-04-30"]],
] as const) test(`每月 ${first.slice(8, 10)} 号的提醒，过了短的月份还回到原来那天`, async () => {
  b = await bench();
  const { alarms } = b.core;
  alarms.set({ at: new Date(first).getTime(), why: "交房租", say: "交房租", repeat: "monthly", byOwner: true });
  const seen: string[] = [];
  for (let i = 0; i < 4; i++) {
    b.clock.set(alarms.nextAt()!);
    alarms.fired(alarms.due()[0]);
    seen.push(dayKey(alarms.nextAt()!));
  }
  expect(seen).toEqual([...days]);
});

for (const [repeat, want] of [["daily", "2027-03-09 周二 09:00"], ["weekly", "2027-03-15 周一 09:00"]] as const) test(`${repeat} 的提醒响过以后定到下一次`, async () => {
  b = await bench();
  b.core.alarms.set({ at: at("2027-03-08T10:01"), why: "看报表", say: "看报表", repeat, byOwner: true });
  b.core.store.run("update alarms set at=?", at("2027-03-08T09:00"));
  b.core.tick();
  expect(next()).toBe(want);
});

test("cron 闹钟：关机错过的只补响一次，再从现在往后排", async () => {
  b = await bench();
  b.core.alarms.set({ at: at("2027-03-08T18:00"), why: "看报表", say: "看报表", repeat: "0 9,18 * * 1-5", byOwner: true });
  const rung = () => b!.core.store.all("select text from conversation where how='reminder'").length;
  await b.pass(8 * 3600);
  expect([rung(), next()]).toEqual([1, "2027-03-09 周二 09:00"]);
  await b.reboot(4 * 86_400); // 周五 18:00 开机，中间错过七次，18:00 正好到点
  expect([rung(), next()]).toEqual([2, "2027-03-15 周一 09:00"]);
});

test("cron 闹钟：全停以后暂停，恢复时跳过停着时错过的", async () => {
  b = await bench();
  const id = b.core.alarms.set({ at: at("2027-03-08T12:00"), why: "巡检", repeat: "0 */2 * * *", byOwner: true });
  await b.core.stop(["all"], "主人叫停");
  await b.pass(5.5 * 3600); // 15:30
  expect(b.core.alarms.nextAt()).toBeUndefined();
  b.core.alarms.resume(id);
  expect(next()).toBe("2027-03-08 周一 16:00");
});

const textOf = (context: { messages: readonly any[] }) => context.messages.map(m => typeof m.content === "string" ? m.content : (m.content ?? []).map((p: any) => p.text ?? "").join("")).join("\n");
const uses = (...calls: ReturnType<typeof call>[]) => say(calls, { stopReason: "toolUse" });
async function start(...steps: FauxResponseStep[]) {
  const faux = await fauxBrain(steps);
  open = rig("2027-03-08T20:10", { calendar: [], nights: {} }, faux.brain);
  return open.sim;
}

test("跟玄武说“工作日九点”：不用写 at，自己算第一次；它看得到人话和原来的 cron", async () => {
  let told = "", later = "";
  const sim = await start(
    uses(call("set_alarm", { why: "看报表", say: "看报表", repeat: "0 9 * * 1-5" })),
    context => { told = textOf(context); return say("好"); },
    say(""), // 夜里收尾
    context => { later = textOf(context); return say("在"); },
  );
  await sim.owner("工作日早上九点提醒我看报表");
  expect(told).toContain("2027-03-09 周二 09:00");
  expect(told).toContain("周一到周五 09:00");
  await sim.advance("2027-03-09T09:30");
  expect(sim.said().filter(s => s.how === "reminder")).toMatchObject([{ text: "看报表", at: new Date("2027-03-09T09:00") }]);
  await sim.owner("在吗");
  expect(later).toContain("2027-03-10 周三 09:00（周一到周五 09:00，cron 0 9 * * 1-5）");
});

test("写了 at 的 cron 从那时起算；写错的、没写时间的退回去说清楚", async () => {
  let told = "";
  const sim = await start(
    uses(call("set_alarm", { at: "2027-04-01 00:00", why: "看报表", say: "看报表", repeat: "0 9 * * 1" }),
      call("set_alarm", { why: "一", repeat: "0 25 * * *" }), call("set_alarm", { why: "二", repeat: "daily" }), call("set_alarm", { why: "三" })),
    context => { told = textOf(context); return say("好"); },
  );
  await sim.owner("四月起每周一九点提醒我看报表");
  expect(told).toContain("2027-04-05 周一 09:00");
  expect(told).toContain("小时");
  expect(told.match(/要写 at/g)?.length).toBe(2);
});
