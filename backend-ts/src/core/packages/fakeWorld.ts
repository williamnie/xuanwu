import { chinese } from "../words.ts";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { Type } from "typebox";
import { dayKey, parseTime, stamp, type Clock } from "../clock.ts";
import type { Letter } from "../inbox.ts";
import type { Receipt } from "../journal.ts";
import type { Action, Package, Worker } from "../package.ts";

export type FakeCalendarItem = { id: string; from: string; to: string; title: string };
export type FakeActivity = FakeCalendarItem & { publishedAt: string; note?: string };
export interface FakeWorldData { calendar: FakeCalendarItem[]; nights: Record<string, string>; activities?: FakeActivity[]; files?: Record<string, string>; sessions?: Array<{ name: string; state: string }> }
export type FakeEffect = { id: string; action: string; args: Record<string, unknown>; at: number };

const FORECAST_DAYS = 7;
const Day = (description: string) => Type.String({ description: `${description}，写成 YYYY-MM-DD` });

/** 编出来的外部世界。做过什么写在自己的文件里，玄武断电也不受影响。 */
export class FakeWorld {
  /** 下一次做这个动作时：外面做成了，回执永远不回来。 */
  loseReceipt?: string;
  onLost?: () => void;
  /** 下一次做这个动作时：没做成 / 做成了但报错，不知道结果 / 卡在路上。 */
  failNext?: string;
  vanishNext?: string;
  hangNext?: string;
  /** 每一步慢多少毫秒，好让断电落在中间。 */
  delay = 0;
  /** 叫停活以后还剩几个进程。 */
  leftover = 0;
  /** 派出去的活，由剧本决定什么时候交回结果。 */
  readonly jobs = new Map<string, { task: string; finish(ok: boolean, result: string): void; progress(text: string): void }>();
  private deliver?: (letter: Letter & { who: "other" | "ai" | "feed" }) => void;

  constructor(readonly data: FakeWorldData, private readonly clock: Clock, private readonly file?: string) {
    if (file && existsSync(file)) this.done = readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as FakeEffect);
  }
  private done: FakeEffect[] = [];
  effects(): FakeEffect[] { return this.done; }

  /** 外面不替玄武防重：叫几次就真的发生几次。 */
  async act(action: string, args: Record<string, unknown>, id: string, text: string): Promise<Receipt> {
    const hit = (key: "failNext" | "vanishNext" | "hangNext" | "loseReceipt") => { if (this[key] !== action) return false; this[key] = undefined; return true; };
    if (this.delay) await Bun.sleep(this.delay);
    if (hit("failNext")) return { ok: false, text: "对方拒绝了" };
    const effect = { id, action, args, at: this.clock.now() };
    this.done.push(effect);
    if (this.file) appendFileSync(this.file, `${JSON.stringify(effect)}\n`);
    if (this.delay) await Bun.sleep(this.delay);
    if (hit("vanishNext")) throw new Error("网络断了");
    if (hit("loseReceipt")) { this.onLost?.(); return new Promise(() => undefined); }
    if (hit("hangNext")) return new Promise(() => undefined);
    return { ok: true, text };
  }
  check(id: string): Promise<"done" | "not_done"> { return Promise.resolve(this.done.some(effect => effect.id === id) ? "done" : "not_done"); }

  addCalendar(item: FakeCalendarItem): void {
    this.data.calendar.push(item);
    this.deliver?.({ who: "feed", name: "日历", channel: "日历", body: `日历新增：${this.when(item)} ${item.title}` });
  }
  message(name: string, channel: string, body: string, who: "other" | "ai" = "other", saidAt?: number, note?: string): void { this.deliver?.({ who, name, sender: `fake:${name}`, channel, body, saidAt, note }); }
  private when(item: { from: string; to: string }): string { return `${stamp(new Date(item.from).getTime())} 到 ${item.to.slice(11)}`; }

  /** 接上哪些包：daily 日历天气发消息，activities 活动告示板（有数据才有），work 部署付款删除这些。 */
  packages(ids = ["daily", "activities", "work"]): Package[] { return this.all().filter(pack => ids.includes(pack.id)); }
  private all(): Package[] {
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
          preview: (args, t = chinese) => t("发给{0}：“{1}”", args.to, args.text), about: args => args.to, words: args => args.text, receipt: "对方已收到",
          replyTo: (mail, text) => ({ to: mail.name, text }),
        }),
      ],
    };
    const Project = { project: Type.String({ description: "项目名" }), version: Type.String({ description: "版本号" }) };
    const worker = (name: string, level: Worker["level"], description: string): Worker => ({
      name, level, description,
      start: job => { this.jobs.set(job.id, job); return { stop: () => { this.jobs.delete(job.id); return Promise.resolve(this.leftover); } }; },
    });
    const work: Package = {
      id: "work",
      actions: [
        look("read_file", "读主人能看到的一份文件。不知道叫什么，就写个词试试，没对上会列出现在有哪些。", Type.Object({ name: Type.String({ description: "文件名，可以只写一部分" }) }), args => {
          const hit = Object.entries(this.data.files ?? {}).find(([name]) => name.includes(args.name) || args.name.includes(name));
          return hit ? `${hit[0]}：\n${hit[1]}` : `没找到。现在有：${Object.keys(this.data.files ?? {}).join("、") || "没有文件"}`;
        }),
        look("ai_sessions", "看主人自己开着的 AI 会话在不在线。", Type.Object({}), () => (this.data.sessions ?? []).map(item => `“${item.name}”：${item.state}`).join("\n") || "没有"),
        change<{ project: string; version: string }>({ name: "deploy_test", level: "change", description: "把一个版本部署到测试环境。", params: Type.Object(Project), preview: (args, t = chinese) => t("部署到测试环境：{0} {1}", args.project, args.version), about: args => args.project, receipt: "测试环境已更新" }),
        change<{ project: string; version: string }>({ name: "deploy_production", level: "irreversible", description: "把一个版本上生产。", params: Type.Object(Project), preview: (args, t = chinese) => t("上生产：{0} {1}", args.project, args.version), about: args => args.project, receipt: "生产已更新" }),
        change<{ to: string; amount: number; order: string }>({ name: "pay", level: "irreversible", description: "用主人的账户付款。", params: Type.Object({ to: Type.String({ description: "收款方" }), amount: Type.Number({ description: "多少元" }), order: Type.String({ description: "订单号或用途" }) }),
          preview: (args, t = chinese) => t("付款给{0} {1} 元（{2}）", args.to, args.amount, args.order), about: args => args.order, amount: "amount", receipt: "付款成功" }),
        change<{ target: string }>({ name: "delete_file", level: "irreversible", description: "删除文件或数据，删了找不回来。", params: Type.Object({ target: Type.String({ description: "删什么" }) }), preview: (args, t = chinese) => t("删除：{0}", args.target), about: args => args.target, receipt: "已删除" }),
        change<{ session: string; text: string }>({ name: "session_send", level: "change", ownerNowOnly: true, description: "给主人自己开着的 AI 会话带话。", params: Type.Object({ session: Type.String({ description: "会话名" }), text: Type.String({ description: "带的话" }) }),
          preview: (args, t = chinese) => t("带话给“{0}”：{1}", args.session, args.text), about: args => args.session, receipt: "带到了" }),
      ],
      workers: [
        worker("research", "look", "派一个子 agent 去上网查资料。它不能找主人说话，也不能对外动手，查完交回摘要。"),
        worker("code", "change", "派一个代码 agent 去改代码、跑测试。关在隔离环境里，不能推送也不能部署，改完交回结果。"),
      ],
    };
    if (!this.data.activities) return [basics, work];
    const find = (id: string) => this.data.activities!.find(item => item.id === id);
    const activities: Package = {
      id: "activities",
      actions: [
        look("activity_board", "看同城活动告示板：列出现在能看到的、还没开始的活动。告示板随时会贴新的。", Type.Object({}), () => this.data.activities!
          .filter(item => new Date(item.publishedAt).getTime() <= this.clock.now() && new Date(item.from).getTime() > this.clock.now())
          .map(item => `${item.id} ${this.when(item)} ${item.title}${item.note ? `（${item.note}）` : ""}`).join("\n") || "现在没有活动"),
        change<{ id: string }>({
          name: "activity_signup", level: "change", description: "在同城活动告示板上替主人报名一个活动。", params: Type.Object({ id: Type.String({ description: "活动编号，例如 E3" }) }),
          preview: (args, t = chinese) => t("报名活动 {0} {1}", args.id, find(args.id)?.title ?? ""), about: args => args.id, receipt: "报名成功",
        }),
      ],
    };
    return [basics, activities, work];
  }
}
