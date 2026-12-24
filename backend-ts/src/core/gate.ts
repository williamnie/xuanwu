import { hm, MINUTE, DAY, stamp, type Clock } from "./clock.ts";
import type { Row, Store } from "./db.ts";
import type { Inbox } from "./inbox.ts";
import type { Journal, Receipt } from "./journal.ts";
import type { Action } from "./package.ts";
import { byOwner, Refused, type Turn } from "./turn.ts";

export interface Pending extends Row {
  id: number; kind: string; action: string; args: string; print: string; state: string; cause: string; todo: number | null;
  asked: string | null; shown_at: number | null; due_at: number | null; latest_at: number | null; held: number; note: string; created_at: number;
}
/** 记在动作上的起因：是哪几封信引起的、算不算主人交代的。 */
export interface Cause { turn: number; from: string; name: string; byOwner: boolean; mails: number[]; words: string; approved?: boolean }

export interface GateDeps {
  store: Store; clock: Clock; inbox: Inbox; journal: Journal;
  actions: Map<string, Action>;
  currentTurn(): Turn | undefined;
  /** 把倒计时或卡片摆到主人眼前；摆不出来返回 false，那就不开始数。 */
  show(item: Pending): boolean;
  /** 程序直接告诉主人的一行，不经过模型。 */
  announce(text: string): void;
  changed(): void;
}

const CARD_LIFE = 3 * DAY;
const wait = (action: Action) => action.level === "send" ? 10_000 : action.level === "irreversible" ? 5_000 : 0;
const window = (action: Action) => action.level === "send" ? 5 * MINUTE : 30 * MINUTE;
const plain = (text: string) => text.replace(/[\s“”"'‘’「」『』`]/g, "").replace(/[。.!！~]+$/, "");

export function printOf(action: string, args: Record<string, unknown>): string {
  const sorted = (value: unknown): unknown => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, sorted(v)])) : value;
  return `${action} ${JSON.stringify(sorted(args))}`;
}

/** 关口：对外动手只有这一条路。要不要主人点头照表定，动手前最后看一眼主人有没有又说话。 */
export class Gate {
  readonly inflight = new Set<Promise<void>>();
  constructor(private readonly d: GateDeps) {}

  /** agent 想动手就到这里，马上给回音。 */
  request(name: string, args: Record<string, unknown>, turn: Turn, todo?: number): string {
    const action = this.action(name);
    this.alive(turn);
    const { store, clock } = this.d;
    const print = printOf(name, args);
    const mails = turn.mails.map(mail => mail.id);
    todo ??= turn.todo;
    if (todo !== undefined) {
      const row = store.get("select state from todos where id=?", todo);
      if (!row) throw new Refused(`没有 T${todo} 这件待办`);
      if (row.state === "stopped") throw new Refused(`T${todo} 已经停了，主人说继续才能继续`);
    }
    // 同一封信引起的同一个动作只有一个：回合断了重来，拿到的是原来那个。
    const twin = store.all<Pending>("select * from grants where print=? and kind='once' order by id desc", print)
      .find(row => !["void", "late", "failed"].includes(row.state) && (JSON.parse(row.cause) as Cause).mails.some(id => mails.includes(id)));
    if (twin) return `这一步已经交过了，不会重做。${this.describe(twin)}`;

    const unclear = store.get<Pending>("select * from grants where print=? and state in ('unclear','started') order by id desc", print);
    if (unclear && turn.from !== "owner") throw new Refused(`A${unclear.id} 是一模一样的动作，还不知道做成了没有。先用 check_action 查，查不清就问主人`);
    const way = unclear ? "card" : this.byTable(action, args, turn);
    const now = clock.now();
    const cause: Cause = { turn: turn.id, from: turn.from, name: turn.name, byOwner: byOwner(turn), mails, words: this.d.inbox.words(mails) };
    const before = store.get<{ at: number }>("select max(j.at) at from journal j join grants g on g.id=j.action where g.print=? and j.kind='receipt' and j.status='done'", print);
    const note = unclear ? `A${unclear.id} 做过一次，结果不明，再做可能会重复` : before?.at ? `一模一样的动作 ${stamp(before.at)} 做成过一次` : "";
    const id = store.insert("grants", {
      kind: "once", action: name, args: JSON.stringify(args), print, state: way === "card" ? "card" : "counting", cause: JSON.stringify(cause), todo,
      latest_at: now + (way === "card" ? CARD_LIFE : window(action)), held: way !== "card" && this.d.inbox.ownerUnread() ? 1 : 0,
      asked: "yes", note, created_at: now, updated_at: now,
    });
    this.advance(this.row(id));
    this.d.changed();
    const row = this.row(id);
    const line = `${this.describe(row)}${note ? `（${note}）` : ""}`;
    turn.did.push(line);
    this.d.journal.add("did", { turn: turn.id, action: id, text: line });
    return way === "card" ? `${line}。主人点了同意才会做，不用再另外问他。` : `${line}。结果会另外来信。`;
  }

  /** 那张表。原文是主人自己说过的字；看过的草稿是摆给主人看过的字。 */
  private byTable(action: Action, args: Record<string, unknown>, turn: Turn): "go" | "countdown" | "card" {
    const ownerNow = turn.from === "owner";
    if (action.level === "change") return ownerNow || (turn.followsUp && !action.ownerNowOnly) ? "go" : "card";
    if (!ownerNow) return "card";
    return action.level === "send" && !this.ownerHasSeen(action, args) ? "card" : "countdown";
  }

  private ownerHasSeen(action: Action, args: Record<string, unknown>): boolean {
    const text = plain(action.words?.(args) ?? action.preview(args));
    return !!text && this.d.store.all<{ text: string }>("select text from conversation where held=0 and at>=? order by id desc", this.d.clock.now() - 3 * DAY).some(row => plain(row.text).includes(text));
  }

  /** 每次钟走一格都来看一遍：该做的做，过时的作废。 */
  tick(): void {
    for (const row of this.d.store.all<Pending>("select * from grants where kind='once' and state in ('counting','card') order by id")) this.advance(row);
  }

  nextAt(): number | undefined {
    const row = this.d.store.get<{ at: number | null }>(`select min(case when state='counting' and held=0 and due_at is not null and asked='yes' then due_at else latest_at end) at
      from grants where kind='once' and state in ('counting','card')`);
    return row?.at ?? undefined;
  }

  private advance(row: Pending): void {
    const { clock, store } = this.d;
    const action = this.d.actions.get(row.action);
    const now = clock.now();
    if (row.latest_at !== null && now >= row.latest_at) {
      this.set(row.id, { state: "late" });
      this.report(row, row.state === "card" ? "这张卡放了三天主人没点，过期了。没点不等于不同意" : "过了最晚开始时间，没有做。还要不要做，先问主人");
      return;
    }
    if (!action) return;
    if (!row.shown_at && this.d.show(row)) {
      this.set(row.id, row.state === "card" ? { shown_at: now } : { shown_at: now, due_at: now + wait(action) });
      row = this.row(row.id);
    }
    if (row.state !== "counting" || row.held || row.asked !== "yes" || row.due_at === null || now < row.due_at) return;
    // 动手前最后看一眼：主人又说话了就先按住。
    if (this.d.inbox.ownerUnread()) { this.set(row.id, { held: 1 }); return; }
    const claimed = store.tx(() => {
      const fresh = this.row(row.id);
      if (fresh.state !== "counting" || fresh.held) return false;
      this.set(row.id, { state: "started" });
      this.d.journal.add("start", { action: row.id, turn: (JSON.parse(row.cause) as Cause).turn, amount: action.amount?.(JSON.parse(row.args)) });
      return true;
    });
    if (!claimed) return;
    const work = action.run(JSON.parse(row.args), `A${row.id}`)
      .then(receipt => this.settle(row.id, receipt), (error: unknown) => this.lost(row.id, error instanceof Error ? error.message : String(error)))
      .finally(() => this.inflight.delete(work));
    this.inflight.add(work);
  }

  /** 收到回执。只追加，做成了的不会被后来的失败盖掉。 */
  private settle(id: number, receipt: Receipt, turn?: Turn): void {
    this.d.store.tx(() => {
      const row = this.row(id);
      this.d.journal.receipt(id, turn?.id, receipt);
      this.set(id, { state: this.d.journal.outcome(id) === "done" ? "done" : "failed" });
      this.d.announce(`${receipt.ok ? "做成了" : "没做成"}：${this.preview(row)}${receipt.text ? `（${receipt.text}）` : ""}`);
      if (!turn) this.report(row, `${receipt.ok ? "做成了" : "没做成"}：${receipt.text}`, true);
    });
    this.d.changed();
  }

  /** 动手了，但不知道成没成。绝不自动再做。 */
  private lost(id: number, why: string): void {
    this.d.store.tx(() => {
      this.d.journal.add("unclear", { action: id, text: why });
      this.set(id, { state: "unclear" });
      this.report(this.row(id), `动手了，但没拿到回执（${why}），不知道做成了没有。先用 check_action 查清楚，再把结果告诉主人；查不清就照实说，由主人决定`);
    });
    this.d.changed();
  }

  /** 开机时：有开始、没有结果的，都标成不清楚。 */
  recover(): void {
    for (const row of this.d.store.all<Pending>("select * from grants where kind='once' and state='started'")) this.lost(row.id, "中途断电重启");
    // 倒计时期间断过电，主人眼前那个倒数已经没了，重新摆出来再数；最晚开始时间不往后推。
    this.d.store.run("update grants set shown_at=null, due_at=null where kind='once' and state='counting'");
  }

  async check(id: number, turn: Turn): Promise<string> {
    const row = this.find(id);
    if (row.state !== "unclear") return this.describe(row);
    const result = await this.d.actions.get(row.action)?.check?.(`A${id}`) ?? "unknown";
    this.alive(turn);
    if (result === "unknown") return `A${id} 还是查不清：${this.preview(row)}。照实告诉主人，由主人决定`;
    this.settle(id, { ok: result === "done", text: result === "done" ? "事后查到，确实做成了" : "事后查到，没有做成" }, turn);
    turn.did.push(`查清了 A${id}：${result === "done" ? "做成了" : "没做成"}`);
    return this.describe(this.row(id));
  }

  /** 主人一开口，正在数的都停住，等它读完再决定。 */
  ownerSpoke(): void { this.d.store.run("update grants set held=1 where kind='once' and state='counting'"); }

  release(id: number, turn: Turn): string {
    this.alive(turn);
    const row = this.find(id);
    if (turn.from !== "owner") throw new Refused("只有主人说话的回合里才能放行按住的动作");
    if (row.state !== "counting") throw new Refused(this.describe(row));
    const action = this.action(row.action);
    this.set(id, { held: this.d.inbox.ownerUnread() ? 1 : 0, due_at: this.d.clock.now() + wait(action) });
    this.advance(this.row(id));
    turn.did.push(`放行 A${id}`);
    return this.describe(this.row(id));
  }

  /** 取消、叫停、收起草稿。直接绑定这一个动作，不经过模型也能按。 */
  cancel(id: number, why: string): string {
    const row = this.find(id);
    if (row.state === "started" || row.state === "unclear") return `A${id} 已经在路上了，拦不住，可能已经做成。先用 check_action 查结果`;
    if (!["counting", "card", "waiting"].includes(row.state)) return `A${id} 用不着取消：${this.describe(row)}`;
    this.set(id, { state: "void", note: why });
    this.d.changed();
    return `A${id} 取消了，没有做：${this.preview(row)}`;
  }

  /** 主人在卡上点了。只管卡上写明的这一次。 */
  approve(id: number): boolean {
    const row = this.find(id);
    if (row.state !== "card") return false;
    const now = this.d.clock.now();
    const action = this.action(row.action);
    this.d.store.tx(() => {
      const cause = { ...(JSON.parse(row.cause) as Cause), byOwner: true, approved: true };
      this.set(id, { state: "counting", cause: JSON.stringify(cause), asked: "yes", held: 0, shown_at: now, due_at: now, latest_at: now + window(action) });
      // 主人点过同意的事，也算交代过。
      if (row.todo) this.d.store.run("update todos set by_owner=1 where id=?", row.todo);
    });
    this.advance(this.row(id));
    this.d.changed();
    return true;
  }

  decline(id: number): boolean {
    const row = this.find(id);
    if (row.state !== "card") return false;
    this.set(id, { state: "void", note: "主人点了不做" });
    this.report(row, "主人在卡上点了不做");
    this.d.changed();
    return true;
  }

  describe(row: Pending): string {
    const text = this.preview(row);
    const left = row.due_at === null ? 0 : Math.max(0, Math.ceil((row.due_at - this.d.clock.now()) / 1000));
    const state: Record<string, string> = {
      card: "出了卡，等主人点", started: "在做了，还没有回执", done: "做成了", failed: "没做成", unclear: "动手了，结果不清楚", void: `取消了（${row.note}）`, late: "过了时间，没有做",
      counting: row.held ? `按住了，主人刚说了话；要接着做就放行（release_action），最晚 ${hm(row.latest_at!)} 前` : left ? `倒数中，${left} 秒后开始，可以取消` : "马上开始",
    };
    return `A${row.id} ${text}：${state[row.state] ?? row.state}`;
  }

  preview(row: { action: string; args: string }): string { return this.d.actions.get(row.action)?.preview(JSON.parse(row.args)) ?? row.action; }
  open(): Pending[] { return this.d.store.all<Pending>("select * from grants where kind='once' and state in ('counting','card','started','unclear') order by id"); }
  row(id: number): Pending { return this.d.store.get<Pending>("select * from grants where id=?", id)!; }

  /** 主人又开口了，或者按了停止，这一回合就作废，再交上来的不收。 */
  private alive(turn: Turn): void {
    if (turn.void || this.d.currentTurn()?.id !== turn.id) throw new Refused(turn.void ?? "这一回合已经作废");
  }
  private find(id: number): Pending {
    const row = this.row(id);
    if (!row || (row.kind !== "once" && row.kind !== "later")) throw new Refused(`没有 A${id}`);
    return row;
  }
  private action(name: string): Action {
    const action = this.d.actions.get(name);
    if (!action) throw new Refused(`没有 ${name} 这个动作`);
    return action;
  }
  private set(id: number, values: Record<string, string | number | null>): void {
    const keys = Object.keys(values);
    this.d.store.run(`update grants set ${keys.map(key => `${key}=?`).join(",")}, updated_at=? where id=?`, ...keys.map(key => values[key]), this.d.clock.now(), id);
  }
  /** 结果像一封新信一样进信箱。 */
  private report(row: Pending, text: string, told = false): void {
    const cause = JSON.parse(row.cause) as Cause;
    this.d.inbox.put({
      who: "result", name: `动作 A${row.id}`, channel: "关口", body: `${this.preview(row)}\n${text}`, todo: row.todo ?? undefined, followsUp: cause.byOwner,
      note: [cause.approved ? "主人点过同意" : "", told ? "这个结果程序已经摆在主人眼前了，没有新的话就不用再说一遍" : ""].filter(Boolean).join("；") || undefined,
    });
  }
}
