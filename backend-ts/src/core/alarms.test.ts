import { afterEach, expect, test } from "bun:test";
import { type Bench, bench } from "./exam/bench.ts";
import { dayKey } from "./clock.ts";

let b: Bench;
afterEach(() => b?.dispose());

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
