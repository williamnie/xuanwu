import { Refused } from "../turn.ts";
import { dayAt, localInstant, nextPeriod } from "./time.ts";
import type { FollowupRule } from "./watchTypes.ts";

type Plan = NonNullable<FollowupRule["period"]>;
export type Slot = { day: string; at: number };
export function firstSlot(plan: Plan): Slot {
  return { day: plan.firstDay, at: localInstant(plan.firstDay, plan.at, plan.zone) };
}

/** 以约定时区的墙上时间计算，月底仍沿用原来的日数。 */
export function nextSlot(plan: Plan, after: string, minimum: number): Slot {
  const today = dayAt(minimum, plan.zone);
  let day = nextPeriod(plan.repeat, plan.firstDay, after, today);
  for (let attempt = 0; attempt < 8; attempt++) {
    try { const at = localInstant(day, plan.at, plan.zone); if (at > minimum) return { day, at }; }
    catch (error) { if (!(error instanceof Refused)) throw error; }
    day = nextPeriod(plan.repeat, plan.firstDay, day, today);
  }
  throw new Refused("暂时算不出下一期的本地时间");
}
