import type { Clock } from "./clock.ts";
import { cronOf, cronText, nextCron } from "./cron.ts";
import type { Row, Store } from "./db.ts";
import { Refused } from "./turn.ts";

export interface Alarm extends Row {
  id: number; at: number; why: string; say: string | null; repeat: string | null; todo: number | null; from_todo: number; by_owner: number; state: string; day: number | null;
  purpose?: string | null; todo_rev?: number | null;
}
const PLAIN: Record<string, { zh: string; en: string }> = { daily: { zh: "每天", en: "Daily" }, weekly: { zh: "每周", en: "Weekly" }, monthly: { zh: "每月", en: "Monthly" } };
/** 重复写成 daily、weekly、monthly，或者五段 cron。存进库之前先过这里。 */
export const repeatOf = (text: string): string => Object.hasOwn(PLAIN, text.trim()) ? text.trim() : cronOf(text);
export const isCron = (repeat: string): boolean => !Object.hasOwn(PLAIN, repeat);
export const repeatText = (repeat: string, language: "zh" | "en"): string => PLAIN[repeat]?.[language] ?? cronText(repeat, language);

/** 闹钟：到点叫醒它，或者把写好的文字原样送给主人（不经过模型）。 */
export class Alarms {
  constructor(private readonly store: Store, private readonly clock: Clock) {}

  set(input: { at: number; why: string; say?: string; repeat?: string; todo?: number; fromTodo?: boolean; byOwner: boolean }): number {
    return this.store.insert("alarms", { at: input.at, why: input.why, say: input.say, repeat: input.repeat, day: input.repeat === "monthly" ? new Date(input.at).getDate() : undefined, todo: input.todo, from_todo: input.fromTodo ? 1 : 0, by_owner: input.byOwner ? 1 : 0 });
  }

  /** 待办改了安排，它原来的那个闹钟作废。 */
  voidForTodo(todo: number, onlyNextStep = false): void {
    this.store.run(`update alarms set state='void' where todo=? and state in ('set','paused')${onlyNextStep ? " and from_todo=1" : ""}`, todo);
  }

  due(): Alarm[] { return this.store.all<Alarm>("select * from alarms where state='set' and at<=? order by at, id", this.clock.now()); }
  waiting(): Alarm[] { return this.store.all<Alarm>("select * from alarms where state in ('set','paused') order by at, id"); }
  nextAt(): number | undefined { return this.store.get<{ at: number | null }>("select min(at) at from alarms where state='set'")?.at ?? undefined; }

  /** 恢复暂停的。停着的时候错过的不补，重复的从下一次开始。 */
  resume(id: number): string {
    const alarm = this.store.get<Alarm>("select * from alarms where id=? and state='paused'", id);
    if (!alarm) throw new Refused(`没有暂停着的 R${id}`);
    if (alarm.purpose && (alarm.purpose === "legacy" || !this.store.get("select 1 from todos where id=? and rev=? and state='open'", alarm.todo, alarm.todo_rev ?? null))) {
      throw new Refused("原待办或时刻已经变了，请重新核对再定闹钟");
    }
    if (alarm.at <= this.clock.now()) {
      if (!alarm.repeat) throw new Refused(`R${id} 的时间已经过了，要的话重新定一个`);
      this.fired(alarm);
    }
    this.store.run("update alarms set state='set' where id=?", id);
    return `R${id} 恢复了`;
  }

  /** 响过了。要重复的直接定到下一次；停机错过的那几次不补响。 */
  fired(alarm: Alarm): void {
    if (!alarm.repeat) { this.store.run("update alarms set state='fired' where id=?", alarm.id); return; }
    if (isCron(alarm.repeat)) {
      const at = nextCron(alarm.repeat, Math.max(alarm.at, this.clock.now()));
      if (at === undefined) this.store.run("update alarms set state='fired' where id=?", alarm.id);
      else this.store.run("update alarms set at=? where id=?", at, alarm.id);
      return;
    }
    const next = new Date(alarm.at);
    const day = alarm.day ?? next.getDate();
    let step = 0;
    while (next.getTime() <= this.clock.now()) {
      step++;
      if (alarm.repeat === "monthly") {
        next.setTime(alarm.at);
        next.setDate(1);
        next.setMonth(next.getMonth() + step);
        next.setDate(Math.min(day, new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate()));
      } else next.setDate(next.getDate() + (alarm.repeat === "weekly" ? 7 : 1));
    }
    this.store.run("update alarms set at=?, day=? where id=?", next.getTime(), alarm.repeat === "monthly" ? day : null, alarm.id); // 早先定的没记过几号，这时记下
  }
}
