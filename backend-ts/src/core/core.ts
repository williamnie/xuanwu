import { chatCoverage, chatPendingFrom } from "./perception/chat/coverage.ts";
import { words, chinese, type Language } from "./words.ts";
import { join } from "node:path";
import { Alarms } from "./alarms.ts";
import { type Attached, Attachments } from "./attachments.ts";
import { atHour, dayKey, stamp, type Clock } from "./clock.ts";
import { Type } from "typebox";
import { Store } from "./db.ts";
import { Gate, type ReallyAsked } from "./gate.ts";
import type { Cause, Pending } from "./gateRows.ts";
import { Inbox, type Letter } from "./inbox.ts";
import { scanCommitments } from "./perception/commitments/index.ts";
import { checkUnknown, nextUnknownCheck } from "./unknownActions.ts";
import { reconcileDrafts } from "./matters/delivery.ts";
import { MatterChain } from "./matters/chain.ts";
import { bindSessionPerception } from "./perception/sessions/bridge.ts";
import { Requester } from "./requester.ts";
import { IssueReports } from "./issueReports.ts";
import { IssueCompletion } from "./issueCompletion.ts";
import { ToolLog } from "./toolLog.ts";
import { recoverTools } from "./legacyTools.ts";
import { Jobs } from "./jobs.ts";
import { Journal } from "./journal.ts";
import { Memory } from "./memory.ts";
import { Loop, TIDY } from "./loop.ts";
import { entryOf } from "./usage.ts";
import type { Brain, Used } from "./model.ts";
import type { Action, Host, Package } from "./package.ts";
import { Skills } from "./skills.ts";
import { type Sorter, Sorting } from "./sort.ts";
import { assertStopScope } from "./authority.ts";
import { stopAll, stopOne } from "./stop.ts";
import { SessionTasks } from "./followup/sessionTasks.ts";
import { Takeovers } from "./followup/takeovers.ts";
import { WatchEvents } from "./followup/events.ts";
import { parseRef, Refused, type Turn } from "./turn.ts";
import { Reviews } from "./packages/delivery/reviews.ts";
import type { ReviewTransport } from "./packages/delivery/reviewTypes.ts";
import { createOwnerRequests } from "./subjectRoutes.ts";
import { recoverAcceptedReviews } from "./packages/delivery/issueReview.ts";
import { readIssueExecutions } from "./packages/issues/executions.ts";
import { Changes } from "./packages/delivery/changes.ts";
import { readChatChanges } from "./packages/issues/chat.ts";
import type { ChangeTransport } from "./packages/delivery/changeTypes.ts";
import { Effects } from "./packages/delivery/effects.ts";
import type { EffectsOptions } from "./packages/delivery/effectTypes.ts";
import { Todos } from "./followup/todos.ts";
import { Snoozes } from "./followup/snoozes.ts";

export type How = "owner" | "reply" | "proactive" | "reminder" | "system";
export interface Entrance {
  /** 把卡片或倒计时摆到主人眼前，摆出来了才返回真。 */
  show(item: Pending): boolean;
  presence(): string;
}
export interface CoreOptions {
  dir: string;
  language?: Language;
  followBrowser?: boolean;
  clock: Clock;
  brain: Brain;
  packages: Package[];
  review?: ReviewTransport;
  changes?: ChangeTransport;
  takeoverDevice?(id: string): boolean;
  effects?: EffectsOptions;
  timeZone?: string;
  entrance: Entrance;
  /** 别人说的话先由它分。不给就全部直接进。 */
  sorter?: Sorter;
  /** 动手前核对那句话。不给就不核对。 */
  reallyAsked?: ReallyAsked;
  /** 一天折合这么多美元就提醒主人一次，默认 20。 */
  dailyUsdAlert?: number;
  /** 模拟时不等真实时间的重试。 */
  simulated?: boolean;
  /** 原因留给诊断，网页只用给主人看的提示。 */
  onModelError?: (why: string, notice: string) => void;
  onTool?: (name: string, args: unknown, answer: string) => void;
  onChange?: () => void;
}

export const TASK = "交代单：要做什么、做到什么算完、需要的材料。对方看不到你的对话，也不该看到用不着的私事";
const PATROL_HOURS = [8, 20];
const TIDY_HOUR = 3;

/** 把各部分接在一起。钟每走一格来一次 tick，该响的响，该做的做，然后让循环看信箱。 */
export class Core {
  readonly instanceId = crypto.randomUUID();
  readonly profileId: string;
  readonly store: Store;
  readonly clock: Clock;
  readonly inbox: Inbox;
  readonly chain = new MatterChain(this);
  readonly requester = new Requester(this);
  readonly issueReports = new IssueReports(this);
  readonly issueCompletion = new IssueCompletion(this);
  readonly toolLog = new ToolLog(this);
  readonly journal: Journal;
  readonly memory: Memory;
  readonly skills: Skills;
  readonly alarms: Alarms;
  readonly todos: Todos;
  readonly snoozes: Snoozes;
  readonly gate: Gate;
  readonly loop: Loop;
  readonly jobs: Jobs;
  readonly delivery?: Reviews;
  readonly sessionTasks?: SessionTasks;
  readonly changes?: Changes;
  readonly takeovers?: Takeovers;
  readonly watches: WatchEvents;
  readonly effects?: Effects;
  readonly sorting: Sorting;
  readonly attachments: Attachments;
  readonly actions = new Map<string, Action>();
  get language(): Language { return this.options.language === "en" ? "en" : "zh"; }
  get t() { return words(this.language); }
  dead = false;
  /** 现在接着的包。 */
  readonly packages: Package[] = [];
  private readonly unplug = new Map<Package, () => void>();

  constructor(readonly options: CoreOptions) {
    this.store = new Store(`${options.dir}/xuanwu.db`);
    this.clock = options.clock;
    this.inbox = new Inbox(this.store, this.clock);
    this.journal = new Journal(this.store, this.clock);
    this.store.run("update tool_results set status='unknown' where status='running'");
    this.memory = new Memory(this.store, this.clock);
    this.skills = new Skills(join(options.dir, "skills"));
    this.attachments = new Attachments(join(options.dir, "uploads"), join(options.dir, "work"), this.store);
    this.alarms = new Alarms(this.store, this.clock);
    this.todos = new Todos(this);
    this.watches = new WatchEvents(this);
    this.snoozes = new Snoozes(this);
    for (const action of options.packages.flatMap(pack => pack.actions)) this.actions.set(action.name, action);
    this.jobs = new Jobs(this, new Map(options.packages.flatMap(pack => pack.workers ?? []).map(worker => [worker.name, worker])));
    if (options.review) {
      this.delivery = new Reviews(this, options.review);
      this.sessionTasks = new SessionTasks(this, options.review);
    }
    this.profileId = createOwnerRequests(this);
    if (options.changes) {
      this.changes = new Changes(this, options.changes);
      const repair = this.watches.repairs.action();
      this.actions.set(repair.name, repair);
      this.takeovers = new Takeovers(this, options.changes);
      const action = this.takeovers.action();
      this.actions.set(action.name, action);
    }
    if (options.effects) {
      this.effects = new Effects(this, options.effects);
      const action = this.effects.action();
      this.actions.set(action.name, action);
      // 已经废弃的项目风险确认卡不能再批准，也不触发推送。
      this.store.run("update grants set state='void', note='项目发布设置已取消' where action='delivery_risk' and state in ('card','waiting','counting','agreed')");
      const scope = this.effects.scopes.action();
      this.actions.set(scope.name, scope);
    }
    // 要改东西的活也是一个对外动作，照样过关口。
    for (const worker of this.jobs.workers.values()) if (worker.level === "change") {
      const chat = worker.name === "code" ? this.changes?.chat : undefined;
      this.actions.set(`job_${worker.name}`, {
        name: `job_${worker.name}`, level: "change", levelOf: worker.levelOf, description: worker.description, get params() { return Type.Object({ ...worker.params?.properties, task: Type.String({ description: TASK }) }); }, offered: worker.offered,
        waits: !!chat,
        tidy: chat ? args => chat.tidy(worker, args) : worker.tidy,
        refuse: chat ? args => chat.refuse(worker, args) : worker.refuse,
        preview: (args, t = chinese) => worker.preview?.(args, t) ?? t("派活（{0}）：{1}", worker.name, args.task),
        run: async (args, id) => {
          try {
            const job = this.launch(worker.name, args.task, args, id);
            return { ok: true, silent: true, text: chat ? `${job} 已登记，等核对项目，结果会另外来信` : `${job} 开工了` };
          } catch (error) {
            if (error instanceof Refused) return { ok: false, text: error.message };
            throw error;
          }
        },
      });
    }
    // 不直接摆给它用：save_skill 在这一回合看过外面的东西时，才走这里等主人点。
    this.actions.set("change_skill", {
      name: "change_skill", level: "change", description: "改技能", params: Type.Object({}), offered: () => false, about: ({ name }) => name,
      preview: ({ name, changed }, t = chinese) => t("改技能“{0}”\n{1}", name, changed),
      run: ({ name, when, steps, files, changed }) => {
        if (this.skills.changes(name, when, steps, files) !== changed) return Promise.resolve({ ok: false, text: "这张卡放着的时候，技能又改过了。看看现在的，要改重新交" });
        this.skills.save(name, when, steps, files);
        return Promise.resolve({ ok: true, text: "" });
      },
    });
    this.loop = new Loop(this);
    this.sorting = new Sorting(this, options.sorter);
    this.gate = new Gate({
      store: this.store, clock: this.clock, inbox: this.inbox, journal: this.journal, actions: this.actions,
      translate: () => this.t, simulated: options.simulated, currentTurn: () => this.loop.current, show: item => options.entrance.show(item),
      announce: text => this.record("system", text, "程序"), changed: () => this.changed(), dead: () => this.dead, carryOn: (receipt, from) => this.jobs.carryOn(receipt, from), reallyAsked: options.reallyAsked,
    });
    options.brain.onUsage = used => this.used(used);
    this.inbox.recover();
    this.gate.recover();
    reconcileDrafts(this);
    this.jobs.recover();
    queueMicrotask(() => {
      void recoverTools(this, (id, result) => this.toolLog.import(id, result)).catch(() => console.warn("[core] 未能补读旧工具记录"));
    });
    for (const pack of options.packages) this.plug(pack);
    recoverAcceptedReviews(this);
    this.delivery?.tick();
    this.changes?.tick();
    // 恢复可能同步查询调用方绑定的实例，等构造函数返回、完成赋值再查。
    if (this.effects) queueMicrotask(() => this.effects?.tick());
  }

  /** 派一个活，凭一个过了关口的动作：算不算主人交代的、属于哪件待办，都照那个动作的。 */
  private launch(kind: string, task: string, args: Record<string, unknown>, act: string): string {
    const row = this.gate.row(parseRef(act)?.id ?? 0);
    if (!row || !["started", "done"].includes(row.state)) throw new Error(`派活要凭一个过了关口的动作，${act || "这里"}没有`);
    const cause = JSON.parse(row.cause) as Cause;
    const from = { todo: row.todo ?? undefined, byOwner: cause.byOwner, turn: cause.turn, requestTurn: cause.requestTurn };
    if (kind === "code" && this.changes) {
      if (!["job_code", "move_issue"].includes(row.action)) throw new Refused("这次没有可核对的开工单");
      return `J${this.changes.open(task, args, act, from)}`;
    }
    return `J${this.jobs.start(kind, task, from, args)}`;
  }

  private host(pack: Package): Host {
    return {
      translate: () => this.t,
      start: (kind, task, args, act) => this.launch(kind, task, this.jobs.workers.get(kind)?.tidy?.(args) ?? args, act),
      stop: job => this.jobs.stopResult(parseRef(job)?.id ?? 0),
      job: job => this.jobs.state(parseRef(job)?.id ?? 0),
      running: kind => this.store.get<{ n: number }>("select count(*) n from jobs where state='running' and kind=?", kind)!.n,
      lacks: (kind, args) => { const worker = this.jobs.workers.get(kind); return !worker ? "没接能派这种活的插件" : worker.offered?.() === false ? "还没有能干这种活的地方" : worker.refuse?.(worker.tidy?.(args) ?? args); },
      byHand: async (name, args, what, device) => {
        const hand = device?.name ?? "网页";
        const now = this.clock.now(), turn: Turn = { id: this.journal.newTurn(`主人在${hand}上${what}`), from: "owner", name: "主人", channel: hand, hand, deviceId: device?.id, followsUp: false, mails: [], startedAt: now, did: [], tools: 0 };
        const { ok, text } = await this.gate.act(name, args, turn);
        if (!ok) throw new Refused(text);
        return text;
      },
      issueExecutions: (id, legacy) => readIssueExecutions(this, id, legacy),
      changeJob: job => this.changes?.forJob(parseRef(job)?.id ?? 0),
      chatChanges: (after, active) => this.changes ? readChatChanges(this, after, active) : [],
      finishChangeIssue: (job, act) => {
        const row = act ? this.gate.row(parseRef(act)?.id ?? 0) : undefined;
        const cause = row && JSON.parse(row.cause) as Cause;
        this.changes?.finishIssue(parseRef(job)?.id ?? 0, !!(row?.action === "move_issue" && cause?.from === "owner" && cause.hand));
      },
      cancelPending: (action, matches) => {
        if (!pack.actions.some(one => one.name === action)) return;
        for (const row of this.gate.open()) {
          if (row.action === action && ["card", "counting", "waiting"].includes(row.state) && matches(JSON.parse(row.args))) {
            this.gate.cancel(row.id, "看板已经变了，这次没有排队");
          }
        }
      },
      defaultAgent: machine => this.jobs.workers.get("code")?.defaultAgent?.(machine),
      quotaPaused: () => this.loop.quotaPaused,
      announce: text => { this.record("system", text, "程序"); this.changed(); },
      tell: (text, key) => { if (this.packages.includes(pack)) this.deliver({ who: "feed", name: pack.page?.name ?? pack.id, channel: "程序", body: text, key }); },
      chatPendingFrom: account => !this.dead && this.packages.includes(pack) ? chatPendingFrom(this.store, pack.id, account) : undefined,
      chatCoverage: report => !this.dead && this.packages.includes(pack) && chatCoverage(this.store, pack.id, report),
      contractUpdated: id => { if (!this.dead && this.packages.includes(pack) && pack.id === "issues") this.issueReports.contractUpdated(id); },
      chatEvent: fact => !this.dead && this.packages.includes(pack) && fact.source === pack.id && this.chain.receive(fact),
      observe: records => { if (!this.dead && this.packages.includes(pack)) { this.store.tx(() => this.watches.receive(records)); this.changed(); } },
      sessionStopped: key => { if (!this.dead && this.packages.includes(pack)) this.sessionTasks?.nudge(key); },
      changed: () => this.changed(),
    };
  }

  /** 接上一个包，开着的时候也能接。带活的包只能开机时给，重启后要靠它接着干。 */
  plug(pack: Package): void {
    for (const action of pack.actions) this.actions.set(action.name, action);
    this.packages.push(pack);
    this.skills.provide(pack.id, pack.skills ?? []);
    bindSessionPerception(pack, this);
    pack.open?.(this.host(pack));
    const off = pack.receive?.(letter => this.deliver(letter));
    if (off) this.unplug.set(pack, off);
    this.changed();
  }
  /** 拔掉一个包：不再收信，它的动作也没有了。 */
  pull(id: string): void {
    for (const pack of this.packages.filter(one => one.id === id)) {
      this.unplug.get(pack)?.();
      this.unplug.delete(pack);
      for (const action of pack.actions) this.actions.delete(action.name);
      this.packages.splice(this.packages.indexOf(pack), 1);
      this.skills.provide(pack.id, []);
      pack.close?.();
    }
    this.changed();
  }
  /** 叫停之前先告诉每个包，免得停了一个它又派一个。 */
  halt(todo?: number): string[] { return this.each(pack => pack.halt?.(todo)); }
  /** 挨个问一遍。哪个包自己出了错，不连累核心和别的包。 */
  each<T>(ask: (pack: Package) => T | undefined): T[] {
    return [...this.packages].flatMap(pack => { try { const got = ask(pack); return got === undefined ? [] : [got]; } catch (error) { console.error(`[core] 插件 ${pack.id} 出错`, error); return []; } });
  }

  /** 主人从自己的入口说话。凭据由入口核对过才走到这里。返回这句话在对话里的编号，重复的没有。 */
  ownerSays(text: string, channel: string, key?: string, note?: string, files: Attached[] = [], link?: { todo: number; before(): void; handled?: boolean }, ownerDevice?: string): number | undefined {
    if (key && this.store.get("select 1 from inbox where key=?", key)) return undefined;
    if (!note && !files?.length && !link && /^(?:重试超长消息|retry oversized messages|取消超长消息|discard oversized messages)$/i.test(text.trim())) {
      const id = this.loop.ownerSays({ who: "owner", name: "主人", channel, body: text, key, ownerDevice }, undefined, true);
      if (id !== undefined) {
        const drop = /^(?:取消|discard)/i.test(text.trim());
        const n = drop ? this.loop.discardHeld() : this.loop.retryHeld();
        const reply = drop
          ? this.language === "en" ? `Discarded ${n} of your oversized messages. Pending actions remain on hold.` : `已取消你发的 ${n} 条超长消息。暂停的动作仍然暂停。`
          : this.language === "en" ? `Retrying ${n} held messages.` : `已重新排入 ${n} 条超长消息。`;
        this.record("reply", reply, channel);
        this.changed();
      }
      return id;
    }
    const notes = [note, ...this.each(pack => pack.named?.(text))].filter(Boolean).join("\n") || undefined;
    const id = this.loop.ownerSays({ who: "owner", name: "主人", channel, body: text, key, note: notes, files: this.attachments.hand(files), todo: link?.todo, ownerDevice }, link?.before, link?.handled);
    this.changed();
    return id;
  }

  /** 别人的消息、系统送来的变化。包不能替主人说话。 */
  deliver(letter: Letter): void {
    if (this.dead) return;
    if (letter.who === "owner") throw new Error("只有主人的入口能标成主人");
    this.store.tx(() => {
      const id = this.inbox.put(letter, this.sorting.takes(letter));
      if (id && letter.sourceRefs) this.chain.associate(id, letter.sourceRefs);
      if (letter.observed?.length) this.watches.receive(letter.observed);
    });
    this.changed();
    this.sorting.kick();
    this.loop.kick();
  }

  /** 主人看得到的一句话。 */
  record(how: How, text: string, channel: string, turn?: Turn, held = false, at = this.clock.now(), files: Attached[] = []): number {
    return this.store.insert("conversation", { at, how, channel, text, turn: turn?.id, did: JSON.stringify(turn?.did ?? []), held: held ? 1 : 0, files: JSON.stringify(files) });
  }

  tick(): void {
    if (this.dead) return;
    const now = this.clock.now();
    const due = this.alarms.due().sort((a, b) => a.at - b.at || Number(b.purpose === "report") - Number(a.purpose === "report") || a.id - b.id);
    for (const alarm of due) this.store.tx(() => {
      if (this.todos.ring(alarm)) return;
      this.alarms.fired(alarm);
      const late = now - alarm.at > 5 * 60_000 ? this.t("（原定 {0}，当时没在运行）", stamp(alarm.at, this.language)) : "";
      if (alarm.say) this.record("reminder", `${alarm.say}${late}`, "提醒");
      else this.inbox.put({ who: "self", name: "闹钟", channel: `R${alarm.id}`, body: alarm.why, saidAt: alarm.at, todo: alarm.todo ?? undefined, followsUp: !!alarm.by_owner, note: alarm.todo ? `属于待办 T${alarm.todo}，内容见眼前情况` : undefined });
    });
    const hour = PATROL_HOURS.filter(value => now >= atHour(now, value)).at(-1);
    if (hour !== undefined) this.patrol(hour);
    this.issueReports.tick(now);
    if (now >= atHour(now, TIDY_HOUR)) this.tidy();
    this.gate.tick();
    if (this.dead) return;
    reconcileDrafts(this);
    checkUnknown(this);
    this.snoozes.tick();
    this.sessionTasks?.tick();
    this.takeovers?.tick();
    this.watches.tick();
    scanCommitments(this);
    this.delivery?.tick();
    this.changes?.tick();
    this.effects?.tick();
    this.each(pack => pack.tick?.());
    this.issueCompletion.tick(now);
    this.changed();
    this.sorting.kick();
    this.loop.kick();
  }

  /** 早晚各看一次清单。有没完的事又没定好什么时候再看，或者过了时间没动静，才叫醒它；攒着的话这时给主人。 */
  private patrol(hour: number): void {
    const now = this.clock.now();
    const key = `patrol:${dayKey(now)}:${hour}`;
    if (this.marked(key)) return;
    this.store.tx(() => {
      this.journal.add("mark", { text: key });
      this.issueReports.revisitLegacy(now);
      this.store.run("update conversation set held=0, at=? where held=1", now);
      this.sorting.report(`${dayKey(now)}:${hour}`);
      const loose = this.store.all(`select * from todos t where state='open' and who='agent' and not exists (select 1 from alarms a where a.todo=t.id and a.state='set' and a.at>?)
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
    if (this.store.get("select 1 from inbox where who in ('owner','other','ai') and coalesce(route,'wake')='wake' and received_at>?", since)) {
      this.inbox.put({ who: "self", name: "夜里收尾", channel: "程序", key, body: "今天的对话要换新的一段了，换完你就只看得到最近几句。还有没记下来的事，现在记进待办或记忆；都记好了就直接结束。" });
    } else this.loop.fresh();
  }

  private marked(key: string): boolean { return !!this.store.get("select 1 from journal where kind='mark' and text=?", key); }

  nextPatrol(): number {
    const now = this.clock.now();
    return PATROL_HOURS.map(hour => atHour(now, hour)).find(at => at > now) ?? atHour(now, PATROL_HOURS[0], 1);
  }

  /** 下一次有事要做是什么时候。拨钟的人靠它一格一格走。 */
  nextAt(): number {
    const now = this.clock.now();
    const hours = [TIDY_HOUR, ...PATROL_HOURS].flatMap(hour => [atHour(now, hour), atHour(now, hour, 1)]).filter(at => at > now);
    return Math.min(...[this.alarms.nextAt(), this.issueReports.nextAt(), this.todos.nextAt(), this.sessionTasks?.nextAt(), this.takeovers?.nextAt(), this.watches.nextAt(), this.snoozes.nextAt(), this.gate.nextAt(), nextUnknownCheck(this), this.loop.nextAt(), this.sorting.nextAt(), ...hours].filter((at): at is number => at !== undefined).map(at => Math.max(at, now)));
  }

  /** 叫停。turn 空着表示主人自己按的。 */
  async stop(refs: string[], why: string, turn?: Turn): Promise<string> {
    assertStopScope(this, refs, turn);
    const lines: string[] = [];
    for (const text of refs) {
      const ref = parseRef(text);
      if (!ref && text !== "all") throw new Refused(`看不懂编号 ${text}`);
      lines.push(ref ? await stopOne(this, ref, why, turn) : await stopAll(this, why, turn));
    }
    return lines.join("\n");
  }

  /** 主人按的停止按钮。不经过模型，正在想的那一回合也一起作废。 */
  async pressStop(ref: string): Promise<string> {
    const turn = this.loop.current;
    if (turn && (ref === "all" || (turn.from !== "owner" && ref === `T${turn.todo}`))) this.loop.interrupt("主人按了停止", true);
    const text = await this.stop([ref], "主人按了停止");
    this.record("system", text, "停止按钮");
    this.changed();
    return text;
  }

  get dailyUsdAlert(): number {
    const limit = this.options.dailyUsdAlert;
    return limit !== undefined && Number.isFinite(limit) && limit > 0 ? limit : 20;
  }

  private used(used: Used): void {
    if (this.dead) return;
    const item = entryOf(this.options.brain, used);
    const amount = item.input + item.cached + item.cacheWrite + item.output + (item.unsplit ?? 0);
    this.journal.add("usage", { turn: item.source === "main" ? this.loop.current?.id : undefined, amount, text: JSON.stringify(item) });
    const now = this.clock.now(), key = `spend-usd:${dayKey(now)}`;
    if (item.usd === null || this.marked(key)) return;
    const today = this.journal.usage(atHour(now, 0)), limit = this.dailyUsdAlert;
    if (today.usd === null || today.usd < limit) return;
    this.journal.add("mark", { text: key });
    const t = this.t, money = (usd: number | null) => usd === null ? t("暂无计价") : t("{0} 美元", usd.toFixed(2));
    const missing = today.unpriced ? t("还有 {0} 笔没有价格，没算在钱里。", today.unpriced) : "";
    this.record("system", t("今天已折合 {0}，达到你定的 {1} 美元提醒线。主脑 {2}，代码活{3} {4}。{5}我照常办事，要停就按停止。", money(today.usd), limit, money(today.main), today.code === null ? "" : t("估算"), money(today.code), missing), "程序");
  }

  habits(): string { return this.memory.habits(); }

  changed(): void { if (!this.dead) this.options.onChange?.(); }
  async idle(): Promise<void> { do { await this.sorting.idle(); await this.loop.idle(); await Promise.all(this.gate.inflight); } while (this.sorting.busy || this.loop.busy || this.gate.inflight.size); }

  /** 像断电一样停下。没收尾的留给下次开机。 */
  close(): void {
    if (this.dead) return;
    this.dead = true;
    this.issueCompletion.close();
    this.delivery?.close();
    this.sessionTasks?.close();
    this.takeovers?.close();
    this.watches.stop();
    this.changes?.close();
    for (const off of this.unplug.values()) off();
    this.each(pack => pack.close?.());
    this.sorting.close();
    this.jobs.close();
    this.loop.close();
    this.store.close();
  }
}
