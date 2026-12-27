import { afterEach, expect, test } from "bun:test";
import { type Bench, bench } from "./exam/bench.ts";
import { dayKey } from "./clock.ts";

let b: Bench;
afterEach(() => b?.dispose());

for (const [first, days] of [
  ["2027-01-31T09:00", ["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]],
  ["2027-01-30T09:00", ["2027-02-28", "2027-03-30", "2027-04-30", "2027-05-30"]],
] as const) test(`每月 ${first.slice(8, 10)} 号的提醒，过了短的月份还回到原来那天`, async () => {
  b = await bench();
  b.clock.set(new Date("2027-01-15T09:00").getTime());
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
