import { Alarms } from "./alarms.ts";
import { atHour, dayKey, stamp, type Clock } from "./clock.ts";
import { Store } from "./db.ts";
import { Gate, type Pending } from "./gate.ts";
import habitsDraft from "./habits.md" with { type: "text" };
import { Inbox, type Letter } from "./inbox.ts";
import { Journal } from "./journal.ts";
import { Loop, TIDY } from "./loop.ts";
import type { Brain } from "./model.ts";
import type { Action, Package } from "./package.ts";
import { stopOne } from "./stop.ts";
import { parseRef, Refused, type Turn } from "./turn.ts";

export type How = "owner" | "reply" | "proactive" | "reminder" | "system";
export interface Entrance {
  /** 把卡片或倒计时摆到主人眼前，摆出来了才返回真。 */
  show(item: Pending): boolean;
  presence(): string;
}
export interface CoreOptions {
  dir: string;
  clock: Clock;
  brain: Brain;
  packages: Package[];
  entrance: Entrance;
  /** 模拟时不等真实时间的重试。 */
  simulated?: boolean;
  onModelError?: (why: string) => void;
  onTool?: (name: string, args: unknown, answer: string) => void;
  onChange?: () => void;
}

const PATROL_HOURS = [8, 20];
const TIDY_HOUR = 3;

/** 把各部分接在一起。钟每走一格来一次 tick，该响的响，该做的做，然后让循环看信箱。 */
export class Core {
  readonly store: Store;
  readonly clock: Clock;
  readonly inbox: Inbox;
  readonly journal: Journal;
  readonly alarms: Alarms;
  readonly gate: Gate;
  readonly loop: Loop;
  readonly actions = new Map<string, Action>();
  dead = false;
  private readonly unplug: Array<() => void> = [];

  constructor(readonly options: CoreOptions) {
    this.store = new Store(`${options.dir}/xuanwu.db`);
    this.clock = options.clock;
    this.inbox = new Inbox(this.store, this.clock);
    this.journal = new Journal(this.store, this.clock);
    this.alarms = new Alarms(this.store, this.clock);
    for (const action of options.packages.flatMap(pack => pack.actions)) this.actions.set(action.name, action);
    this.loop = new Loop(this);
    this.gate = new Gate({
      store: this.store, clock: this.clock, inbox: this.inbox, journal: this.journal, actions: this.actions,
      currentTurn: () => this.loop.current, show: item => options.entrance.show(item),
      announce: text => this.record("system", text, "程序"), changed: () => this.changed(),
    });
    options.brain.onUsage = used => { if (!this.dead) this.journal.add("usage", { turn: this.loop.current?.id, text: JSON.stringify(used) }); };
    this.inbox.recover();
    this.gate.recover();
    for (const pack of options.packages) {
      const off = pack.receive?.(letter => this.deliver(letter));
      if (off) this.unplug.push(off);
    }
  }

  /** 主人从自己的入口说话。凭据由入口核对过才走到这里。 */
  ownerSays(text: string, channel: string, key?: string): void {
    this.loop.ownerSays({ who: "owner", name: "主人", channel, body: text, key });
    this.changed();
  }

  /** 别人的消息、系统送来的变化。包不能替主人说话。 */
  deliver(letter: Letter): void {
    if (this.dead) return;
    if (letter.who === "owner") throw new Error("只有主人的入口能标成主人");
    this.inbox.put(letter);
    this.changed();
    this.loop.kick();
  }

  /** 主人看得到的一句话。 */
  record(how: How, text: string, channel: string, turn?: Turn, held = false): number {
    return this.store.insert("conversation", { at: this.clock.now(), how, channel, text, turn: turn?.id, did: JSON.stringify(turn?.did ?? []), held: held ? 1 : 0 });
  }

  tick(): void {
    if (this.dead) return;
    const now = this.clock.now();
    for (const alarm of this.alarms.due()) this.store.tx(() => {
      this.alarms.fired(alarm);
      const late = now - alarm.at > 5 * 60_000 ? `（原定 ${stamp(alarm.at)}，当时没在运行）` : "";
      if (alarm.say) this.record("reminder", `${alarm.say}${late}`, "提醒");
      else this.inbox.put({ who: "self", name: "闹钟", channel: `R${alarm.id}`, body: alarm.why, saidAt: alarm.at, todo: alarm.todo ?? undefined, followsUp: !!alarm.by_owner, note: alarm.todo ? `属于待办 T${alarm.todo}，内容见眼前情况` : undefined });
    });
    const hour = PATROL_HOURS.filter(value => now >= atHour(now, value)).at(-1);
    if (hour !== undefined) this.patrol(hour);
    if (now >= atHour(now, TIDY_HOUR)) this.tidy();
    this.gate.tick();
    this.changed();
    this.loop.kick();
  }

  /** 早晚各看一次清单。有没完的事又没定好什么时候再看，或者过了时间没动静，才叫醒它；攒着的话这时给主人。 */
  private patrol(hour: number): void {
    const now = this.clock.now();
    const key = `patrol:${dayKey(now)}:${hour}`;
    if (this.marked(key)) return;
    this.store.tx(() => {
      this.journal.add("mark", { text: key });
      this.store.run("update conversation set held=0, at=? where held=1", now);
      const loose = this.store.all(`select * from todos t where state='open' and not exists (select 1 from alarms a where a.todo=t.id and a.state='set' and a.at>?)
        and not exists (select 1 from inbox i where i.todo=t.id and i.state!='done')`, now);
      if (loose.length) this.inbox.put({ who: "self", name: "巡视", channel: hour < 12 ? "早上" : "晚上", body: `这几件没完，也没定好什么时候再看：${loose.map(row => `T${row.id} ${row.title}`).join("；")}`, key });
    });
  }

  /** 夜里换新的一段会话。白天跟人说过话，换之前让它先把该记的记下来。 */
  private tidy(): void {
    const now = this.clock.now();
    const key = `${TIDY}${dayKey(now)}`;
    if (this.loop.busy || this.inbox.unfinished() || this.marked(key)) return;
    this.journal.add("mark", { text: key });
    const since = this.store.get<{ at: number | null }>("select max(received_at) at from inbox where key like 'tidy:%'")?.at ?? 0;
    if (this.store.get("select 1 from inbox where who in ('owner','other','ai') and received_at>?", since)) {
      this.inbox.put({ who: "self", name: "夜里收尾", channel: "程序", key, body: "今天的对话要换新的一段了，换完你就只看得到最近几句。还有没记下来的事，现在记进待办或记忆；都记好了就直接结束。" });
    } else this.loop.fresh();
  }

  private marked(key: string): boolean { return !!this.store.get("select 1 from journal where kind='mark' and text=?", key); }

  /** 下一次有事要做是什么时候。拨钟的人靠它一格一格走。 */
  nextAt(): number {
    const now = this.clock.now();
    const hours = [TIDY_HOUR, ...PATROL_HOURS].flatMap(hour => [atHour(now, hour), atHour(now, hour, 1)]).filter(at => at > now);
    return Math.min(...[this.alarms.nextAt(), this.gate.nextAt(), this.loop.nextAt(), ...hours].filter((at): at is number => at !== undefined).map(at => Math.max(at, now)));
  }

  stop(refs: string[], why: string): string {
    return this.store.tx(() => refs.map(text => {
      const ref = parseRef(text);
      if (!ref) throw new Refused(`看不懂编号 ${text}`);
      return stopOne(this, ref, why);
    }).join("\n"));
  }

  /** 主人改过的习惯页存在库里，没改过就用初稿。 */
  habits(): string { return this.store.get<{ text: string }>("select text from memory where kind='habits' order by id desc")?.text ?? habitsDraft; }

  changed(): void { if (!this.dead) this.options.onChange?.(); }
  async idle(): Promise<void> { do { await this.loop.idle(); await Promise.all(this.gate.inflight); } while (this.loop.busy || this.gate.inflight.size); }

  /** 像断电一样停下。没收尾的留给下次开机。 */
  close(): void {
    if (this.dead) return;
    this.dead = true;
    for (const off of this.unplug) off();
    this.loop.close();
    this.store.close();
  }
}
