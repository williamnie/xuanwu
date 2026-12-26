import { atHour, dayKey, hm, MINUTE, DAY, parseTime, stamp, type Clock } from "./clock.ts";
import type { Row, Store } from "./db.ts";
import type { Inbox } from "./inbox.ts";
import type { Journal, Receipt } from "./journal.ts";
import { type Action, type Level, levelOf } from "./package.ts";
import { byOwner, Refused, type Turn } from "./turn.ts";

export interface Pending extends Row {
  id: number; kind: string; action: string; args: string; print: string; state: string; cause: string; todo: number | null;
  spec: string; root: number | null; asked: string | null; shown_at: number | null; due_at: number | null; latest_at: number | null; held: number; note: string; created_at: number;
}
/** 记在动作上的起因：是哪几封信引起的、算不算主人交代的。 */
export interface Cause { turn: number; from: string; name: string; byOwner: boolean; mails: number[]; words: string; approved?: boolean; job?: string; /** 主人在哪个页面上亲手做的。 */ hand?: string }

/** 长期授权写明的字段。少一项就不能生效。 */
export interface GrantSpec {
  /** 谁能触发：程序核实过的名字；定时的写“闹钟”。 */
  who: string[];
  action: string;
  /** 动作的每个参数各写一个样子，* 代表任意一段。 */
  args: Record<string, string>;
  amount_max?: number;
  amount_total?: number;
  times: number;
  period: "day" | "week" | "month";
  until: string;
  why: string;
}
export type ReallyAsked = (input: { said: string; before: string; action: string; at: number }) => Promise<boolean>;

export interface GateDeps {
  store: Store; clock: Clock; inbox: Inbox; journal: Journal;
  actions: Map<string, Action>;
  currentTurn(): Turn | undefined;
  /** 把倒计时或卡片摆到主人眼前；摆不出来返回 false，那就不开始数。 */
  show(item: Pending): boolean;
  /** 程序直接告诉主人的一行，不经过模型。 */
  announce(text: string): void;
  dead(): boolean;
  /** 没做完的转成一个活接着做，返回给 agent 看的回执。 */
  carryOn(receipt: Receipt, from: { todo?: number; byOwner: boolean; turn?: number; job?: string; signal?: AbortSignal }): Receipt | Promise<Receipt>;
  /** 动手前核对那句话。不给就不核对。 */
  reallyAsked?: ReallyAsked;
  changed(): void;
}

const CARD_LIFE = 3 * DAY;
const wait = (level: Level) => level === "send" ? 10_000 : level === "irreversible" ? 5_000 : 0;
/** 长期授权只管刚说的话。停机、排队耽误了这么久的，先问主人。 */
const GRANT_FRESH = 30 * MINUTE;
const window = (level: Level) => level === "send" ? 5 * MINUTE : 30 * MINUTE;
const amountOf = (action: Action, args: Record<string, unknown>) => action.amount ? Number(args[action.amount]) : undefined;
const plain = (text: string) => text.replace(/[\s“”"'‘’「」『』`]/g, "").replace(/[。.!！~]+$/, "");

const fits = (pattern: string, value: unknown, any = ".*") => new RegExp(`^${pattern.split("*").map(part => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(any)}$`, "s").test(String(value ?? ""));
/** 命令里 * 只代表一段普通的参数，接不上另一条命令。 */
const ONE_COMMAND = "[^;|&<>`$()\\n\\r]*";
/** 命令的输出可能很长，摆给主人看的只要开头。 */
const brief = (text: string) => text.length > 300 ? `${text.slice(0, 300)}……` : text;
/** 一个当场在等的结果。 */
interface Slot { receipt?: Receipt; ended: Promise<void>; end(): void }
const FINAL = ["done", "failed", "unclear", "void", "late", "agreed"];
/** 点晚了的卡交回去重新看，这么久内再交上来算批过。 */
const AGREED = 30 * MINUTE;

export function printOf(action: string, args: Record<string, unknown>): string {
  const sorted = (value: unknown): unknown => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, sorted(v)])) : value;
  return `${action} ${JSON.stringify(sorted(args))}`;
}

/** 关口：对外动手只有这一条路。要不要主人点头照表定，动手前最后看一眼主人有没有又说话。 */
export class Gate {
  readonly inflight = new Set<Promise<void>>();
  /** 正在核对的。 */
  readonly checking = new Set<Promise<void>>();
  /** 正在做的，和叫停它的开关。 */
  private readonly cuts = new Map<number, AbortController>();
  /** 有人当场在等结果的，不另外来信。 */
  private readonly waiting = new Map<number, Slot>();
  constructor(private readonly d: GateDeps) {}

  /** 交上去，能当场做的等到结果再返回。patient 是子 agent：出了卡也等着，主人点了接着做。 */
  async act(name: string, args: Record<string, unknown>, turn: Turn, options: { todo?: number; runAt?: number; condition?: string } = {}, more: { signal?: AbortSignal; patient?: boolean; waiting?(text: string): () => void } = {}): Promise<Receipt> {
    const slot = this.slot();
    const { text, id } = this.submit(name, args, turn, options, id => { if (more.patient || this.action(name).waits) this.waiting.set(id, slot); });
    if (id === undefined || this.waiting.get(id) !== slot) return { ok: true, text };
    const { state } = this.row(id);
    if (!FINAL.includes(state) && state !== "started" && !more.patient) { this.waiting.delete(id); return { ok: true, text }; }
    return await this.outcome(id, slot, more);
  }
  private slot(): Slot { const slot = {} as Slot; slot.ended = new Promise<void>(yes => { slot.end = yes; }); return slot; }
  private async outcome(id: number, slot: Slot, { signal, patient, waiting }: { signal?: AbortSignal; patient?: boolean; waiting?(text: string): () => void }): Promise<Receipt> {
    const { state } = this.row(id);
    if (!FINAL.includes(state)) {
      const back = state === "started" ? undefined : waiting?.(this.preview(this.row(id)));
      if (!signal?.aborted) {
        const quit = () => slot.end();
        signal?.addEventListener("abort", quit, { once: true });
        await slot.ended;
        signal?.removeEventListener("abort", quit);
      }
      back?.();
    }
    if (this.d.dead()) return { ok: false, text: "玄武关了" };
    const row = this.row(id);
    // 子 agent 被叫停时还在收尾的，结果没人要了，不另外来信。
    if (slot.receipt || !patient || row.state !== "started") this.waiting.delete(id);
    if (slot.receipt) return slot.receipt;
    // 没等到就走了：还在做的，结果另外来信。
    return { ok: false, text: `${this.describe(row)}${row.note ? `（${row.note}）` : ""}${row.state === "started" ? "。结果会另外来信" : ""}` };
  }

  /** 子 agent 在重启前交上去、还没有结果的，接着等。 */
  async rejoin(job: string, more: { signal?: AbortSignal; waiting?(text: string): () => void }): Promise<string[]> {
    const rows = this.ofJob(job).filter(row => ["card", "counting", "started", "unclear"].includes(row.state));
    return await Promise.all(rows.map(async row => {
      const slot = this.slot(), what = this.preview(row);
      if (row.state !== "unclear") this.waiting.set(row.id, slot);
      const { ok, text } = await this.outcome(row.id, slot, { ...more, patient: true });
      return `${what}：${ok ? "做成了，" : ""}${text}`;
    }));
  }
  /** 子 agent 停了：它还没做的都不做了，正在做的也停。 */
  dropJob(job: string, why: string): void {
    for (const row of this.ofJob(job)) if (["card", "counting", "waiting", "agreed"].includes(row.state)) this.set(row.id, { state: "void", note: why }); else this.cuts.get(row.id)?.abort();
    this.d.changed();
  }
  private ofJob(job: string): Pending[] { return this.d.store.all<Pending>("select * from grants where kind='once' and state in ('card','counting','waiting','agreed','started','unclear') and json_extract(cause,'$.job')=? order by id", job); }

  /** agent 想动手就到这里，马上给回音。runAt、condition 是主人先定好、到时候再做的。 */
  request(name: string, args: Record<string, unknown>, turn: Turn, options: { todo?: number; runAt?: number; condition?: string; /** 不管表上怎么写都要主人点，写明为什么。 */ ask?: string } = {}): string { return this.submit(name, args, turn, options).text; }

  private submit(name: string, args: Record<string, unknown>, turn: Turn, options: { todo?: number; runAt?: number; condition?: string; ask?: string }, made?: (id: number) => void): { text: string; id?: number } {
    const action = this.action(name);
    this.alive(turn);
    args = action.tidy?.(args) ?? args;
    const wrong = action.refuse?.(args);
    if (wrong) throw new Refused(wrong);
    const level = levelOf(action, args), repeats = !!action.repeats && (level === "look" || level === "change");
    const { store, clock } = this.d;
    const print = printOf(name, args);
    const mails = turn.mails.map(mail => mail.id);
    const todo = options.todo ?? turn.todo;
    if (todo !== undefined) {
      const row = store.get("select state from todos where id=?", todo);
      if (!row) throw new Refused(`没有 T${todo} 这件待办`);
      if (row.state === "stopped") throw new Refused(`T${todo} 已经停了，主人说继续才能继续`);
    }
    const ban = store.all<Pending>("select * from grants where kind='ban' and state='on' and action=?", name).find(row => this.fitsAll(action, JSON.parse(row.args), args));
    if (ban) throw new Refused(`主人禁止了这个动作（G${ban.id}：${ban.note}）。要解除得主人自己点`);

    const same = store.all<Pending>("select * from grants where print=? and kind in ('once','later') order by id desc", print);
    // 同一封信引起的同一个动作只有一个：回合断了重来，拿到的是原来那个。
    // 能重复做的，这一回合里再做一遍就是真要再做一遍。
    const twin = same.find(row => !["void", "late", "failed", "agreed"].includes(row.state) && (this.causeOf(row).turn === turn.id ? !repeats || row.state === "card" : this.causeOf(row).mails.some(id => mails.includes(id))));
    if (twin) return { text: `这一步已经交过了，不会重做。${this.describe(twin)}${twin.note ? `（${twin.note}）` : ""}${twin.state === "card" ? "。卡在他眼前，不用再交" : ""}${repeats && twin.state === "done" ? `\n当时的结果：${this.d.journal.receiptOf(twin.id)}` : ""}` };
    const unclear = repeats ? undefined : same.find(row => row.state === "unclear" || row.state === "started");
    if (unclear && turn.from !== "owner") throw new Refused(`A${unclear.id} 是一模一样的动作，还不知道做成了没有。先用 check_action 查，查不清就问主人`);
    const card = same.find(row => row.state === "card");
    if (card && turn.from !== "owner") return { text: `已经有一样的卡了。${this.describe(card)}` };

    // 先定好的动作，条件到了：参数一模一样才算批过，只管这一次。
    const planned = same.find(row => row.state === "waiting");
    const later = options.runAt !== undefined || !!options.condition;
    if (planned && !later) {
      if (planned.due_at !== null && turn.from !== "owner") return { text: `已经定好了，到时间会自己做。${this.describe(planned)}` };
      if (planned.due_at === null) {
        this.set(planned.id, { state: "counting", due_at: clock.now(), latest_at: clock.now() + window(level), held: this.d.inbox.ownerUnread() ? 1 : 0 });
        return { text: this.answer(planned.id, turn), id: planned.id };
      }
    }

    const granted = turn.from === "owner" || unclear ? undefined : this.standingFor(action, args, turn);
    const saidAt = Math.min(...turn.mails.map(mail => mail.said_at)), stale = !!granted && this.tooOld(turn);
    const standing = stale ? undefined : granted;
    // 主人点晚了的那张卡：重新看过，还是同一件、一样轻重，就算批过，只管这一次。
    const agreed = later || !action.staleAfter || (!turn.job && (turn.from === "other" || turn.from === "ai")) ? undefined
      : store.all<Pending>("select * from grants where state='agreed' and action=? and latest_at>? order by id desc", name, clock.now()).find(row => { const was = JSON.parse(row.args) as Record<string, unknown>; return this.causeOf(row).job === turn.job && this.about(action, was) === this.about(action, args) && levelOf(action, was) === level; });
    const way = unclear || options.ask ? "card" : standing || agreed ? "go" : this.byTable(action, args, turn);
    // 同一件事只留一张卡：主人直接说了，或者内容变了，旧的作废。
    const about = this.about(action, args);
    for (const old of [...(card ? [card] : []), ...(agreed ? [agreed] : []), ...(planned && !later ? [planned] : []), ...store.all<Pending>("select * from grants where kind in ('once','later') and state='card' and action=? and print!=?", name, print)
      .filter(row => this.about(action, JSON.parse(row.args)) === about && ((todo !== undefined && row.todo === todo) || this.causeOf(row).mails.some(id => mails.includes(id))))]) this.set(old.id, { state: "void", note: "换成新的了" });

    const now = clock.now();
    const cause: Cause = { turn: turn.id, from: turn.from, name: turn.name, byOwner: byOwner(turn) || !!agreed, mails, words: this.d.inbox.words(mails), ...(agreed ? { approved: true } : {}), ...(turn.job ? { job: turn.job } : {}), ...(turn.hand ? { hand: turn.hand } : {}) };
    const before = repeats ? undefined : store.get<{ at: number }>("select max(j.at) at from journal j join grants g on g.id=j.action where g.print=? and j.kind='receipt' and j.status='done'", print);
    const note = [unclear ? `A${unclear.id} 做过一次，结果不明，再做可能会重复` : before?.at ? `一模一样的动作 ${stamp(before.at)} 做成过一次` : "", standing ? `按长期授权 G${standing.id}` : "", stale ? `${turn.name} ${stamp(saidAt)} 说的，隔太久了，不按长期授权 G${granted!.id} 直接做` : "", options.ask ?? ""].filter(Boolean).join("；");
    // 凭一句话去动手的才核对：主人刚说的，或者有授权的人说的。
    const byWords = way !== "card" && !turn.hand && !!this.d.reallyAsked && (turn.from === "owner" || (!!standing && (turn.from === "other" || turn.from === "ai")));
    const ready = later ? "waiting" : "counting";
    const id = store.insert("grants", {
      kind: later ? "later" : "once", action: name, args: JSON.stringify(args), print, state: way === "card" ? "card" : ready, cause: JSON.stringify(cause), todo, root: standing?.root,
      spec: JSON.stringify(later ? { runAt: options.runAt, condition: options.condition } : standing ? { grant: standing.id } : {}),
      due_at: later && way !== "card" && options.runAt !== undefined ? Math.max(options.runAt, now + wait(level)) : agreed ? now : null,
      latest_at: way === "card" ? now + CARD_LIFE : later ? (options.runAt === undefined ? null : options.runAt + window(level)) : now + window(level),
      ...(agreed ? { shown_at: now } : {}),
      held: way !== "card" && !later && !((turn.job || turn.hand) && level === "change") && this.d.inbox.ownerUnread() ? 1 : 0, asked: byWords ? null : "yes", note, created_at: now, updated_at: now,
    });
    if (byWords) this.verify(id, cause.words);
    made?.(id);
    return { text: this.answer(id, turn), id };
  }

  private answer(id: number, turn: Turn): string {
    this.advance(this.row(id));
    this.d.changed();
    const row = this.row(id);
    const line = `${this.describe(row)}${row.note ? `（${row.note}）` : ""}`;
    turn.did.push(line);
    this.d.journal.add("did", { turn: turn.id, action: id, text: line });
    return row.state === "card" ? `${line}。卡已经在他眼前了，不用再另外问他。` : `${line}。结果会另外来信。`;
  }

  /** 同一件事已经用别的办法办了，等着点的旧卡收走。 */
  replaced(name: string, about: string): void {
    for (const row of this.d.store.all<Pending>("select * from grants where kind='once' and state='card' and action=?", name)) if (this.about(this.action(name), JSON.parse(row.args)) === about) this.set(row.id, { state: "void", note: "换成新的了" });
  }

  /** 核对和倒计时同时做。只能拦，不能放；没答上来也当作对不上。 */
  private verify(id: number, words: string): void {
    const row = this.row(id);
    const mails = this.causeOf(row).mails;
    const said = this.d.store.all(`select body, said_at, received_at from inbox where id in (${mails.join(",")}) order by id`)
      .map(mail => `${stamp(mail.said_at)} 说的${mail.received_at - mail.said_at > 2 * MINUTE ? `，${stamp(mail.received_at)} 才收到` : ""}：${mail.body}`).join("\n");
    const plan = JSON.parse(row.spec) as { runAt?: number; condition?: string };
    const when = plan.runAt ? `（先定好的，${stamp(plan.runAt)} 做）` : plan.condition ? `（先定好的，等“${plan.condition}”成立才做）` : "（现在就做）";
    const work = this.d.reallyAsked!({ said, before: this.wordsBefore(row), action: `${this.preview(row)}${when}`, at: row.created_at }).catch(() => false).then(ok => {
      if (this.d.dead()) return;
      const now = this.row(id);
      if (!["counting", "waiting"].includes(now.state)) return;
      this.d.journal.add("asked", { action: id, status: ok ? "yes" : "no", text: words });
      if (ok) this.set(id, { asked: "yes" });
      else this.toCard(id, "再核对时，觉得那句话不是在要这个");
      this.advance(this.row(id));
      this.d.changed();
    }).finally(() => this.checking.delete(work));
    this.checking.add(work);
  }
  /** 那句话前面的几句：主人的看主人这段对话，别人的看他发来的。 */
  private wordsBefore(row: Pending): string {
    const cause = this.causeOf(row);
    const first = Math.min(...cause.mails);
    const rows = cause.from === "owner"
      ? this.d.store.all("select how, text, at from conversation where held=0 and how in ('owner','reply','proactive') and at<=? order by at desc, id desc limit 7", row.created_at).filter(line => !cause.words.includes(line.text)).map(line => ({ who: line.how === "owner" ? "主人" : "玄武", text: line.text, at: line.at }))
      : this.d.store.all("select name, body, said_at from inbox where who in ('other','ai') and name=? and id<? order by id desc limit 5", cause.name, first).map(line => ({ who: line.name, text: line.body, at: line.said_at }));
    return rows.reverse().map(line => `${stamp(line.at)} ${line.who}：${line.text.slice(0, 300)}`).join("\n");
  }
  private toCard(id: number, note: string): void { this.set(id, { state: "card", asked: "yes", held: 0, shown_at: null, due_at: null, latest_at: this.d.clock.now() + CARD_LIFE, note }); }

  /** 那张表。原文是主人自己说过的字；看过的草稿是摆给主人看过的字。 */
  private byTable(action: Action, args: Record<string, unknown>, turn: Turn): "go" | "countdown" | "card" {
    const ownerNow = turn.from === "owner", level = levelOf(action, args);
    if (level === "look") return "go";
    if (level === "change") return ownerNow || (turn.followsUp && !action.ownerNowOnly) ? "go" : "card";
    if (!ownerNow) return "card";
    return level === "send" && !this.ownerHasSeen(action, args) ? "card" : "countdown";
  }

  private ownerHasSeen(action: Action, args: Record<string, unknown>): boolean {
    const text = plain(action.words?.(args) ?? action.preview(args));
    const since = this.d.clock.now() - 3 * DAY;
    return !!text && (this.d.store.all<{ text: string }>("select text from conversation where held=0 and at>=? order by id desc", since).some(row => plain(row.text).includes(text))
      || this.d.store.all<Pending>("select * from grants where action=? and shown_at>=?", action.name, since).some(row => plain(action.words?.(JSON.parse(row.args)) ?? "") === text));
  }

  // —— 长期授权：程序只比字段 ——

  private fitsAll(action: Action, patterns: Record<string, string>, args: Record<string, unknown>): boolean { return Object.entries(patterns).every(([key, pattern]) => fits(pattern, args[key], action.strict?.includes(key) ? ONE_COMMAND : undefined)); }

  private standingFor(action: Action, args: Record<string, unknown>, turn: Turn): Pending | undefined {
    if (turn.from !== "other" && turn.from !== "ai" && turn.from !== "self") return undefined;
    return this.d.store.all<Pending>("select * from grants where kind='standing' and state='on' and action=? order by id desc", action.name).find(row => {
      const spec = JSON.parse(row.spec) as GrantSpec;
      return spec.who.includes(turn.name) && (turn.name !== "闹钟" || turn.from === "self") && this.fitsAll(action, spec.args, args)
        // 授权里没提到的参数（例如后来才有的“在哪台电脑上”），不算授权过。
        && Object.entries(args).every(([key, value]) => value === undefined || key === action.amount || key in spec.args) && !this.overQuota(row, amountOf(action, args));
    });
  }

  /** 这封信引起的事，有没有卡在等主人点。 */
  cardFor(turn: Turn): boolean { return this.open().some(row => row.state === "card" && this.causeOf(row).mails.some(id => turn.mails.some(mail => mail.id === id))); }
  private tooOld(turn: Turn): boolean { return this.d.clock.now() - Math.min(...turn.mails.map(mail => mail.said_at)) > GRANT_FRESH; }
  /** 这一回合这个人用得上的长期授权。话隔太久了，就用不上。 */
  grantsOf(turn: Turn): Pending[] {
    if (this.tooOld(turn)) return [];
    return this.d.store.all<Pending>("select * from grants where kind='standing' and state='on' order by id").filter(row => (JSON.parse(row.spec) as GrantSpec).who.includes(turn.name));
  }

  /** 额度从流水现算：本期做成的，加上在路上的和结果不明的。提额换了新的一条，已用的还算着。 */
  private overQuota(row: Pending, amount = 0): string | undefined {
    const spec = JSON.parse(row.spec) as GrantSpec;
    const now = this.d.clock.now();
    if (dayKey(now) > spec.until) return "授权到期了";
    if (spec.amount_max !== undefined && amount > spec.amount_max) return "单次超过上限";
    const start = new Date(atHour(now, 0));
    if (spec.period === "week") start.setDate(start.getDate() - (start.getDay() + 6) % 7);
    if (spec.period === "month") start.setDate(1);
    const used = this.d.store.all<{ action: number; amount: number | null }>("select action, amount from journal where kind='start' and grant_root=? and at>=?", row.root, start.getTime())
      .filter(entry => this.d.journal.outcome(entry.action) !== "failed");
    if (used.length >= spec.times) return "次数用完了";
    if (spec.amount_total !== undefined && used.reduce((sum, entry) => sum + (entry.amount ?? 0), amount) > spec.amount_total) return "总额不够了";
    return undefined;
  }

  /** 起草长期授权。主人在卡上点了才生效；只是收紧的，主人说了马上生效。 */
  draftGrant(spec: GrantSpec, turn: Turn, replaces?: number): string {
    this.alive(turn);
    if (!byOwner(turn)) throw new Refused("长期授权只能由主人提出来");
    const action = this.action(spec.action);
    if (action.level === "look") throw new Refused("只是看，用不着授权");
    const missing = (action.params.required ?? Object.keys(action.params.properties)).filter(key => key !== action.amount && !spec.args?.[key]);
    if (!spec.who?.length) missing.push("who");
    if (!(spec.times >= 1)) missing.push("times");
    if (!["day", "week", "month"].includes(spec.period)) missing.push("period");
    if (parseTime(`${spec.until} 00:00`) === undefined) missing.push("until");
    if (action.amount) for (const key of ["amount_max", "amount_total"] as const) if (!((spec[key] ?? 0) > 0)) missing.push(key);
    if (missing.length) throw new Refused(`授权要写全才能生效，还缺：${missing.join("、")}`);
    spec = { ...spec, args: action.tidy?.(spec.args) ?? spec.args };
    const old = replaces === undefined ? undefined : this.row(replaces);
    if (replaces !== undefined && (old?.kind !== "standing" || !["on", "paused"].includes(old.state))) throw new Refused(`没有还在用的 G${replaces}`);
    const now = this.d.clock.now();
    const direct = !!old && turn.from === "owner" && this.tighter(JSON.parse(old.spec), spec);
    return this.d.store.tx(() => {
      const id = this.d.store.insert("grants", {
        kind: "standing", action: spec.action, args: JSON.stringify(spec.args), spec: JSON.stringify({ ...spec, replaces }), state: direct ? "on" : "card", note: spec.why,
        cause: JSON.stringify({ turn: turn.id, from: turn.from, name: turn.name, byOwner: true, mails: turn.mails.map(mail => mail.id), words: "" } satisfies Cause),
        latest_at: now + CARD_LIFE, created_at: now, updated_at: now,
      });
      this.set(id, { root: old?.root ?? id });
      if (direct) this.set(old.id, { state: "off" });
      this.advance(this.row(id));
      const line = `${this.describeGrant(this.row(id))}`;
      turn.did.push(line);
      this.d.journal.add("did", { turn: turn.id, text: line });
      return direct ? `${line}。只是收紧，已经生效` : `${line}。主人在卡上点了才生效，聊天里说好不算`;
    });
  }

  private tighter(old: GrantSpec, next: GrantSpec): boolean {
    return old.action === next.action && next.who.every(name => old.who.includes(name)) && Object.entries(next.args).every(([key, pattern]) => fits(old.args[key] ?? "", pattern))
      && old.period === next.period && next.times <= old.times && next.until <= old.until && (next.amount_max ?? 0) <= (old.amount_max ?? 0) && (next.amount_total ?? 0) <= (old.amount_total ?? 0);
  }

  /** 暂停、恢复、永久关掉一条授权。turn 空着表示主人自己按的。 */
  setGrant(id: number, state: "on" | "paused" | "off", turn: Turn | undefined): string {
    const row = this.row(id);
    if (!row || (row.kind !== "standing" && row.kind !== "ban")) throw new Refused(`没有 G${id}`);
    if (turn) {
      this.alive(turn);
      if (turn.from !== "owner") throw new Refused("只有主人能改授权");
      if (row.kind === "ban") throw new Refused("解除禁止项要主人自己点");
    }
    if (row.state === "off" || row.state === "card" && state === "on" || row.state === "late") throw new Refused(`G${id} 现在不能这样改`);
    this.set(id, { state });
    this.d.changed();
    return this.describeGrant(this.row(id));
  }

  /** 主人说以后都不许做的。只有主人说了算，马上生效。 */
  forbid(name: string, args: Record<string, string>, why: string, turn: Turn): string {
    this.alive(turn);
    if (turn.from !== "owner") throw new Refused("只有主人能定禁止项");
    args = this.action(name).tidy?.(args) ?? args;
    const now = this.d.clock.now();
    const id = this.d.store.insert("grants", { kind: "ban", action: name, args: JSON.stringify(args), state: "on", note: why, created_at: now, updated_at: now });
    const line = this.describeGrant(this.row(id));
    turn.did.push(line);
    return line;
  }

  describeGrant(row: Pending): string {
    const args = Object.entries(JSON.parse(row.args) as Record<string, string>).map(([key, value]) => `${key}=${this.d.actions.get(row.action)?.show?.(key, value) ?? value}`).join("，");
    const state = { on: "生效中", paused: "暂停了", off: "关掉了", card: "等主人点", late: "没点，过期了" }[row.state] ?? row.state;
    if (row.kind === "ban") return `G${row.id} 禁止：${row.action}（${args || "全部"}），${state}`;
    const spec = JSON.parse(row.spec) as GrantSpec;
    const each = { day: "每天", week: "每周", month: "每月" }[spec.period];
    const money = spec.amount_total === undefined ? "" : `，单次不超过 ${spec.amount_max}、${each}一共不超过 ${spec.amount_total}`;
    return `G${row.id} 长期授权（${spec.why}）：${spec.who.join("、")} 可以触发 ${row.action}（${args}），${each}最多 ${spec.times} 次${money}，到 ${spec.until}，${state}`;
  }
  grants(): Pending[] { return this.d.store.all<Pending>("select * from grants where kind in ('standing','ban') and state in ('on','paused','card') order by id"); }

  /** 每次钟走一格都来看一遍：该做的做，过时的作废。 */
  tick(): void {
    for (const row of this.d.store.all<Pending>("select * from grants where state in ('counting','card') or state='waiting' and due_at<=? order by id", this.d.clock.now())) this.advance(row);
  }

  nextAt(): number | undefined {
    const row = this.d.store.get<{ at: number | null }>(`select min(case when state in ('counting','waiting') and held=0 and due_at is not null and asked='yes' then due_at else latest_at end) at
      from grants where state in ('counting','card','waiting')`);
    return row?.at ?? undefined;
  }

  private advance(row: Pending): void {
    const { clock, store } = this.d;
    const action = this.d.actions.get(row.action);
    const now = clock.now();
    if (row.latest_at !== null && now >= row.latest_at) {
      const waited = this.waiting.has(row.id);
      this.set(row.id, { state: "late" });
      if (row.kind !== "standing" && !waited) this.report(row, row.state === "card" ? "这张卡放了三天主人没点，过期了。没点不等于不同意" : "过了最晚开始时间，没有做。还要不要做，先问主人");
      return;
    }
    if (!action) return;
    if (!row.shown_at) {
      // 从摆出来那一刻开始数，没人看见就不数。按长期授权做的、不用倒数的，没人看着也照做。
      const seen = this.d.show(row);
      const delay = row.root ? 0 : wait(levelOf(action, JSON.parse(row.args)));
      const starts = row.state === "counting" && row.kind === "once" && (seen || (!delay && row.due_at === null));
      if (seen || starts) this.set(row.id, { ...(seen ? { shown_at: now } : {}), ...(starts ? { due_at: now + delay } : {}) });
      row = this.row(row.id);
    }
    if (row.state === "waiting" && row.shown_at && row.asked === "yes" && row.due_at !== null && now >= row.due_at) {
      this.set(row.id, { state: "counting" });
      row = this.row(row.id);
    }
    if (row.state !== "counting" || row.held || row.asked !== "yes" || row.due_at === null || now < row.due_at) return;
    // 动手前最后看一眼：主人又说话了就先按住。
    const args = JSON.parse(row.args) as Record<string, unknown>;
    // 子 agent 在后台改的、主人在页面上亲手点的不按：他说的话多半跟它无关，要停有停止。
    const { job, hand } = this.causeOf(row);
    if (this.d.inbox.ownerUnread() && !((job || hand) && levelOf(action, args) === "change")) { this.set(row.id, { held: 1 }); return; }
    // 一个短事务：没取消、没叫停、额度够，才记下“开始”并占住额度。
    const claimed = store.tx(() => {
      const fresh = this.row(row.id);
      if (fresh.state !== "counting" || fresh.held) return false;
      if (fresh.root) {
        const grant = this.row((JSON.parse(fresh.spec) as { grant: number }).grant);
        const over = grant.state === "on" ? this.overQuota(grant, amountOf(action, args)) : "授权停了";
        if (over) { this.toCard(row.id, over); this.set(row.id, { root: null }); return false; }
        this.d.announce(`按长期授权 G${grant.id}（${this.causeOf(fresh).name}提的）：${this.preview(row)}`);
      }
      this.set(row.id, { state: "started" });
      this.d.journal.add("start", { action: row.id, turn: this.causeOf(row).turn, grantRoot: fresh.root ?? undefined, amount: amountOf(action, args) });
      return true;
    });
    if (!claimed) return;
    const cut = action.waits ? new AbortController() : undefined, cause = this.causeOf(row);
    if (cut) this.cuts.set(row.id, cut);
    const work = action.run(args, `A${row.id}`, cut?.signal, this.d.journal.log({ turn: cause.turn, action: row.id }))
      .then(async receipt => this.settle(row.id, receipt.going && !this.d.dead() ? await this.d.carryOn(receipt, { todo: row.todo ?? undefined, byOwner: cause.byOwner, turn: cause.turn, job: cause.job, signal: cut?.signal }) : receipt)).catch((error: unknown) => this.lost(row.id, error instanceof Error ? error.message : String(error)))
      .finally(() => { this.inflight.delete(work); this.cuts.delete(row.id); });
    this.inflight.add(work);
  }

  /** 收到回执。只追加，做成了的不会被后来的失败盖掉。 */
  private settle(id: number, receipt: Receipt, turn?: Turn): void {
    if (this.d.dead()) return;
    this.d.store.tx(() => {
      const row = this.row(id);
      this.d.journal.receipt(id, turn?.id, receipt);
      const slot = this.waiting.get(id);
      if (slot) slot.receipt = receipt;
      this.set(id, { state: this.d.journal.outcome(id) === "done" ? "done" : "failed" });
      if (slot) { slot.end(); this.waiting.delete(id); }
      // 主人在卡上点过的，做成没做成要让他看到。
      if (slot && !this.causeOf(this.row(id)).approved) return;
      if (receipt.ok && receipt.silent) return;
      this.d.announce(`${receipt.ok ? "做成了" : "没做成"}：${this.preview(row)}${receipt.text ? `（${brief(receipt.text)}）` : ""}`);
      if (!turn && !slot) this.report(row, `${receipt.ok ? "做成了" : "没做成"}：${receipt.text}`, true);
    });
    this.d.changed();
  }

  /** 动手了，但不知道成没成。绝不自动再做。 */
  private lost(id: number, why: string): void {
    if (this.d.dead()) return;
    this.d.store.tx(() => {
      this.d.journal.add("unclear", { action: id, text: why });
      const slot = this.waiting.get(id);
      if (slot) { slot.receipt = { ok: false, text: `动手了，但没拿到回执（${why}），不知道做成了没有。先查清楚再往下做，别直接重来` }; this.waiting.delete(id); }
      this.set(id, { state: "unclear" });
      if (slot) slot.end(); else this.report(this.row(id), `动手了，但没拿到回执（${why}），不知道做成了没有。先用 check_action 查清楚，再把结果告诉主人；查不清就照实说，由主人决定`);
    });
    this.d.changed();
  }

  /** 开机时：有开始、没有结果的，都标成不清楚。 */
  recover(): void {
    for (const row of this.d.store.all<Pending>("select * from grants where state='started'")) this.lost(row.id, "中途断电重启");
    // 核对到一半断了，当作没答上来。
    for (const row of this.d.store.all<Pending>("select * from grants where state in ('counting','waiting') and asked is null")) this.toCard(row.id, "没来得及核对那句话");
    // 倒计时期间断过电，主人眼前那个倒数已经没了，重新摆出来再数；最晚开始时间不往后推。先定好的早就摆出来过，到点照做。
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
  ownerSpoke(): void { this.d.store.run("update grants set held=1 where state='counting'"); }

  release(id: number, turn: Turn): string {
    this.alive(turn);
    const row = this.find(id);
    if (turn.from !== "owner") throw new Refused("只有主人说话的回合里才能放行按住的动作");
    if (row.state !== "counting") throw new Refused(this.describe(row));
    const action = this.action(row.action);
    this.set(id, { held: this.d.inbox.ownerUnread() ? 1 : 0, due_at: this.d.clock.now() + wait(levelOf(action, JSON.parse(row.args))) });
    this.advance(this.row(id));
    turn.did.push(`放行 A${id}`);
    return this.describe(this.row(id));
  }

  /** 取消、叫停、收起草稿。直接绑定这一个动作，不经过模型也能按。 */
  cancel(id: number, why: string): string {
    const row = this.find(id);
    const cut = row.state === "started" ? this.cuts.get(id) : undefined;
    if (cut) { cut.abort(); return `A${id} 正在做，叫停了，可能已经做了一半：${this.preview(row)}`; }
    if (row.state === "started" || row.state === "unclear") return `A${id} 已经在路上了，拦不住，可能已经做成。先用 check_action 查结果`;
    if (!["counting", "card", "waiting"].includes(row.state)) return `A${id} 用不着取消：${this.describe(row)}`;
    this.set(id, { state: "void", note: why });
    this.d.changed();
    return `A${id} 取消了，没有做：${this.preview(row)}`;
  }

  /** 主人在卡上点了。只管卡上写明的这一次。 */
  approve(id: number): boolean {
    const row = this.row(id);
    if (row?.state !== "card") return false;
    const now = this.d.clock.now();
    if (row.kind === "standing") {
      const { replaces } = JSON.parse(row.spec) as { replaces?: number };
      this.d.store.tx(() => { this.set(id, { state: "on" }); if (replaces !== undefined) this.set(replaces, { state: "off" }); });
      this.d.announce(`生效了：${this.describeGrant(this.row(id))}`);
      this.d.changed();
      return true;
    }
    const action = this.action(row.action), level = levelOf(action, JSON.parse(row.args));
    const plan = JSON.parse(row.spec) as { runAt?: number; condition?: string };
    if (row.kind === "once" && action.staleAfter && now - row.created_at > action.staleAfter) {
      const text = `主人点了同意。不过这张卡放了 ${Math.round((now - row.created_at) / MINUTE)} 分钟，情况可能变了，没有照搬。先重新看一眼，还是这件事，就用同样的 what 和 level 再交一次，会直接做，只这一次`;
      this.set(id, { cause: JSON.stringify({ ...this.causeOf(row), byOwner: true, approved: true }), latest_at: now + AGREED, note: text, state: "agreed" });
      if (row.todo) this.d.store.run("update todos set by_owner=1 where id=?", row.todo);
      if (!this.waiting.has(id)) this.report(this.row(id), text);
      this.d.changed();
      return true;
    }
    this.d.store.tx(() => {
      const cause = { ...this.causeOf(row), byOwner: true, approved: true };
      this.set(id, { cause: JSON.stringify(cause), asked: "yes", held: 0, shown_at: now, ...(row.kind === "later" && (plan.condition || (plan.runAt ?? 0) > now)
        ? { state: "waiting", due_at: plan.runAt ?? null, latest_at: plan.runAt === undefined ? null : plan.runAt + window(level) }
        : { state: "counting", due_at: now, latest_at: now + window(level) }) });
      // 主人点过同意的事，也算交代过。
      if (row.todo) this.d.store.run("update todos set by_owner=1 where id=?", row.todo);
    });
    this.advance(this.row(id));
    this.d.changed();
    return true;
  }

  decline(id: number): boolean {
    const row = this.row(id);
    if (row?.state !== "card") return false;
    const waited = this.waiting.has(id);
    this.set(id, { state: "void", note: "主人点了不做" });
    if (row.kind !== "standing" && !waited) this.report(row, "主人在卡上点了不做");
    this.d.changed();
    return true;
  }

  describe(row: Pending): string {
    const clock = (at: number) => new Date(at).toLocaleTimeString("sv");
    const plan = JSON.parse(row.spec) as { runAt?: number; condition?: string };
    const text = this.preview(row);
    const left = row.due_at === null ? 0 : Math.max(0, Math.ceil((row.due_at - this.d.clock.now()) / 1000));
    const state: Record<string, string> = {
      card: "出了卡，等主人点；他要是在对话里说了同意，你就用同样的参数再交一次", started: "在做了，还没有回执", done: "做成了", failed: "没做成", unclear: "动手了，结果不清楚", void: `取消了（${row.note}）`, late: "过了时间，没有做", agreed: "主人点了同意，等着重新看一眼再做",
      waiting: `先定好的，${plan.runAt === undefined ? `等“${plan.condition}”成立后，你用同样的参数再交一次就会做` : `${stamp(plan.runAt)} 自动做`}，之前都能取消`,
      counting: row.held ? `按住了，没有做：${row.shown_at ? `${clock(row.shown_at)} 刚在主人眼前开始倒数，` : ""}没数完主人就说了话。他还要做才放行（release_action），最晚 ${hm(row.latest_at!)} 前` : left ? `倒数中，${left} 秒后开始，可以取消` : "马上开始",
    };
    return `A${row.id} ${text}：${state[row.state] ?? row.state}`;
  }

  preview(row: { action: string; args: string }): string { return this.d.actions.get(row.action)?.preview(JSON.parse(row.args)) ?? row.action; }
  open(): Pending[] { return this.d.store.all<Pending>("select * from grants where kind in ('once','later') and state in ('counting','card','started','unclear','waiting') order by id"); }
  private causeOf(row: Pending): Cause { return JSON.parse(row.cause) as Cause; }
  private about(action: Action, args: Record<string, unknown>): string { return action.about?.(args) ?? printOf(action.name, args); }
  /** 一天内取消掉的。主人按的按钮不经过模型，靠这个让它知道。 */
  cancelled(): Pending[] { return this.d.store.all<Pending>("select * from grants where kind in ('once','later') and state='void' and note!='换成新的了' and updated_at>=? order by updated_at desc limit 5", this.d.clock.now() - DAY); }
  row(id: number): Pending { return this.d.store.get<Pending>("select * from grants where id=?", id)!; }

  /** 主人又开口了，或者按了停止，这一回合就作废，再交上来的不收。 */
  private alive(turn: Turn): void {
    if (turn.void || (!turn.job && !turn.hand && this.d.currentTurn()?.id !== turn.id)) throw new Refused(turn.void ?? "这一回合已经作废");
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
    if (typeof values.state === "string" && FINAL.includes(values.state)) this.waiting.get(id)?.end();
  }
  /** 结果像一封新信一样进信箱。 */
  private report(row: Pending, text: string, told = false): void {
    const cause = this.causeOf(row);
    this.d.inbox.put({
      who: "result", name: `动作 A${row.id}`, channel: "关口", body: `${this.preview(row)}\n${text}`, todo: row.todo ?? undefined, followsUp: cause.byOwner,
      note: [cause.approved ? "主人点过同意" : "", told ? "这个结果程序已经摆在主人眼前了，没有新的话就不用再说一遍" : ""].filter(Boolean).join("；") || undefined,
    });
  }
}
