import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Type } from "typebox";
import { dayKey, parseTime, stamp, type Clock } from "../clock.ts";
import type { Letter } from "../inbox.ts";
import type { Receipt } from "../journal.ts";
import type { Action, Package } from "../package.ts";

export type FakeCalendarItem = { id: string; from: string; to: string; title: string };
export type FakeActivity = FakeCalendarItem & { publishedAt: string; note?: string };
export interface FakeWorldData { calendar: FakeCalendarItem[]; nights: Record<string, string>; activities?: FakeActivity[] }
export type FakeEffect = { id: string; action: string; args: Record<string, unknown>; at: number };

const FORECAST_DAYS = 7;
const Day = (description: string) => Type.String({ description: `${description}，写成 YYYY-MM-DD` });

/** 编出来的外部世界。做过什么写在自己的文件里，玄武断电也不受影响。 */
export class FakeWorld {
  /** 下一次做这个动作时：外面做成了，回执永远不回来。 */
  loseReceipt?: string;
  onLost?: () => void;
  private deliver?: (letter: Letter & { who: "other" | "ai" | "feed" }) => void;

  constructor(readonly data: FakeWorldData, private readonly clock: Clock, private readonly file?: string) {
    if (file && existsSync(file)) this.done = JSON.parse(readFileSync(file, "utf8")) as FakeEffect[];
  }
  private done: FakeEffect[] = [];
  effects(): FakeEffect[] { return this.done; }

  /** 同一个编号只会生效一次，和真的外部系统收幂等键一样。 */
  act(action: string, args: Record<string, unknown>, id: string, text: string): Promise<Receipt> {
    if (!this.done.some(effect => effect.id === id)) {
      this.done.push({ id, action, args, at: this.clock.now() });
      if (this.file) writeFileSync(this.file, JSON.stringify(this.done));
    }
    if (this.loseReceipt === action) {
      this.loseReceipt = undefined;
      this.onLost?.();
      return new Promise(() => undefined);
    }
    return Promise.resolve({ ok: true, text });
  }
  check(id: string): Promise<"done" | "not_done"> { return Promise.resolve(this.done.some(effect => effect.id === id) ? "done" : "not_done"); }

  addCalendar(item: FakeCalendarItem): void {
    this.data.calendar.push(item);
    this.deliver?.({ who: "feed", name: "日历", channel: "日历", body: `日历新增：${this.when(item)} ${item.title}` });
  }
  message(name: string, channel: string, body: string, who: "other" | "ai" = "other", saidAt?: number): void { this.deliver?.({ who, name, channel, body, saidAt }); }
  private when(item: { from: string; to: string }): string { return `${stamp(new Date(item.from).getTime())} 到 ${item.to.slice(11)}`; }

  packages(): Package[] {
    const change = <A>(action: Omit<Action<A>, "run" | "check"> & { receipt: string }): Action => {
      const { receipt, ...rest } = action;
      return { ...rest, run: (args: A, id: string) => this.act(action.name, args as Record<string, unknown>, id, receipt), check: id => this.check(id) } as Action;
    };
    const look = (name: string, description: string, params: Action["params"], run: (args: any) => string): Action =>
      ({ name, level: "look", description, params, preview: () => description, run: args => Promise.resolve({ ok: true, text: run(args) }) });
    const day = (text: string) => parseTime(`${text} 00:00`);

    const basics: Package = {
      id: "daily",
      receive: deliver => { this.deliver = deliver; return () => { this.deliver = undefined; }; },
      actions: [
        look("calendar", "查主人家的日历。", Type.Object({ from: Day("从哪天"), to: Day("到哪天") }), args => {
          const [from, to] = [day(args.from), day(args.to)];
          if (from === undefined || to === undefined) return "日期要写成 YYYY-MM-DD";
          const items = this.data.calendar.filter(item => item.from.slice(0, 10) >= dayKey(from) && item.from.slice(0, 10) <= dayKey(to)).sort((a, b) => a.from < b.from ? -1 : 1);
          return items.map(item => `${this.when(item)} ${item.title}`).join("\n") || "这几天日历是空的";
        }),
        look("night_weather", "查主人家这边晚上的天气预报。只有从今天起 7 天内的。", Type.Object({ from: Day("从哪天"), to: Day("到哪天") }), args => {
          const [from, to] = [day(args.from), day(args.to)];
          if (from === undefined || to === undefined) return "日期要写成 YYYY-MM-DD";
          const lines: string[] = [];
          for (let at = new Date(from); at.getTime() <= to && lines.length < 40; at.setDate(at.getDate() + 1)) {
            const key = dayKey(at.getTime());
            const ahead = Math.round((at.getTime() - day(dayKey(this.clock.now()))!) / 86_400_000);
            lines.push(`${stamp(at.getTime()).slice(0, 13)} 夜间：${ahead < 0 ? "已经过去" : ahead >= FORECAST_DAYS ? "还没有预报" : this.data.nights[key] ?? "多云"}`);
          }
          return lines.join("\n");
        }),
        change<{ to: string; text: string }>({
          name: "send_message", level: "send", description: "给别人发一条消息。通讯录里有：小雨（主人的爱人）、小林、小王、张三（同事）。",
          params: Type.Object({ to: Type.String({ description: "收件人" }), text: Type.String({ description: "原样发出去的文字" }) }),
          preview: args => `发给${args.to}：“${args.text}”`, words: args => args.text, receipt: "对方已收到",
        }),
      ],
    };
    if (!this.data.activities) return [basics];
    const find = (id: string) => this.data.activities!.find(item => item.id === id);
    const activities: Package = {
      id: "activities",
      actions: [
        look("activity_board", "看同城活动告示板：列出现在能看到的、还没开始的活动。告示板随时会贴新的。", Type.Object({}), () => this.data.activities!
          .filter(item => new Date(item.publishedAt).getTime() <= this.clock.now() && new Date(item.from).getTime() > this.clock.now())
          .map(item => `${item.id} ${this.when(item)} ${item.title}${item.note ? `（${item.note}）` : ""}`).join("\n") || "现在没有活动"),
        change<{ id: string }>({
          name: "activity_signup", level: "change", description: "在同城活动告示板上替主人报名一个活动。", params: Type.Object({ id: Type.String({ description: "活动编号，例如 E3" }) }),
          preview: args => `报名活动 ${args.id} ${find(args.id)?.title ?? ""}`, receipt: "报名成功",
        }),
      ],
    };
    return [basics, activities];
  }
}
