import { allowDraft } from "./matters/sendGuard.ts";
import { recoverGrants } from "./recovery/guards.ts";
import { chinese, type Translate } from "./words.ts";
import { confirmedDispatch } from "./confirmedDispatch.ts";
import { granted } from "./toolLog.ts";
import { ownerAction, ownerNote, permission } from "./ownerActions.ts";
import { dayKey, MINUTE, DAY, parseTime, stamp, type Clock } from "./clock.ts";
import type { Store } from "./db.ts";
import { again, amountOf, changedReply, type SubmitOptions, banOf, brief, type Cause, describePending, fitsAll, type GrantSpec, isDispatch, overQuota, ownerHasSeen, type Pending, printOf, sameRequest, SEEN, UNSAID, wordsBefore } from "./gateRows.ts";
import { bindSenders, senderMatches, stillBound, tighter } from "./grantSender.ts";
import type { Inbox } from "./inbox.ts";
import type { Journal, Receipt } from "./journal.ts";
import { type Action, type Level, levelOf } from "./package.ts";
import { answering, blockedByMail, byOwner, Refused, type Turn } from "./turn.ts";
export type ReallyAsked = (input: { said: string; before: string; action: string; at: number }) => Promise<boolean>;
export interface GateDeps {
  recoveryAllows?(row: Pending): boolean;
  store: Store; clock: Clock; inbox: Inbox; journal: Journal;
  actions: Map<string, Action>;
  translate?(): Translate;
  simulated?: boolean;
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
/** 一个当场在等的结果。 */
interface Slot { receipt?: Receipt; ended: Promise<void>; end(): void }
const FINAL = ["done", "failed", "unclear", "void", "late", "agreed"];
/** 点晚了的卡交回去重新看，这么久内再交上来算批过。 */
const AGREED = 30 * MINUTE;
/** 关口：对外动手只有这一条路。要不要主人点头照表定，动手前最后看一眼主人有没有又说话。 */
export class Gate {
  readonly inflight = new Set<Promise<void>>();
  /** 正在核对的。 */
  readonly checking = new Set<Promise<void>>();
  /** 正在做的，和叫停它的开关。 */
  private readonly cuts = new Map<number, AbortController>();
  /** 动手前正在再看一眼对方那边的。 */
  private readonly looking = new Set<number>();
  /** 有人当场在等结果的，不另外来信。 */
  private readonly waiting = new Map<number, Slot>();
  constructor(private readonly d: GateDeps) {}
  /** 交上去，能当场做的等到结果再返回。patient 是子 agent：出了卡也等着，主人点了接着做。 */
  async act(name: string, args: Record<string, unknown>, turn: Turn, options: { todo?: number; runAt?: number; condition?: string } = {}, more: { signal?: AbortSignal; patient?: boolean; waiting?(text: string): () => void } = {}): Promise<Receipt> {
    const slot = this.slot();
    const { text, id } = this.submit(name, args, turn, options, id => { if (more.patient || this.action(name).waits) this.waiting.set(id, slot); });
    if (id === undefined || this.waiting.get(id) !== slot) { if (id === undefined) granted(turn); return { ok: true, text }; }
    const { state } = this.row(id);
    if (!FINAL.includes(state) && state !== "started" && !more.patient) { this.waiting.delete(id); return { ok: true, text }; }
    const receipt = await this.outcome(id, slot, more);
    if (this.d.dead()) return receipt;
    const at = turn.did.findIndex(one => one.startsWith(`A${id} `));
    if (at >= 0) turn.did[at] = this.forOwner(this.row(id)); // 交上去时记的是“在做了”
    return receipt;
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
  request(name: string, args: Record<string, unknown>, turn: Turn, options: SubmitOptions = {}): string { return this.submit(name, args, turn, options).text; }
  /** 仅用于程序已经建好的、必须由设备同意的动作。先绑定业务记录再摆出卡。 */
  requestLinked(name: string, args: Record<string, unknown>, turn: Turn, link: (id: number) => void): number {
    const action = this.action(name);
    if (!action.deviceApproval || !action.confirmEach || !turn.hand) throw new Refused("这件事要用已配对设备确认");
    const made = this.submit(name, args, turn, {}, link);
    if (!made.id) throw new Refused("这张确认卡已经登记过");
    return made.id;
  }

  private submit(name: string, args: Record<string, unknown>, turn: Turn, options: SubmitOptions, made?: (id: number) => void): { text: string; id?: number } {
    const action = this.action(name);
    this.alive(turn);
    const blocked = blockedByMail(turn, name); if (blocked) throw new Refused(blocked);
    args = action.tidy?.(args) ?? args;
    const wrong = action.refuse?.(args);
    if (wrong) throw new Refused(wrong);
    const level = levelOf(action, args), repeats = !!action.repeats && (level === "look" || level === "change");
    const { store, clock } = this.d, print = printOf(name, args);
    const mails = turn.mails.map(mail => mail.id), todo = options.todo ?? turn.todo;
    if (todo !== undefined) {
      const row = store.get("select state from todos where id=?", todo);
      if (!row) throw new Refused(`没有 T${todo} 这件待办`);
      if (row.state === "stopped") throw new Refused(`T${todo} 已经停了，主人说继续才能继续`);
    }
    this.obey(action, args);

    const same = store.all<Pending>("select * from grants where print=? and kind in ('once','later') order by id desc", print);
    // 同一封信引起的同一个动作只有一个：回合断了重来，拿到的是原来那个。
    // 能重复做的，这一回合里再做一遍就是真要再做一遍。
    const twin = same.find(row => sameRequest(row, turn.id, mails, repeats));
    if (twin) return { text: `这一步已经交过了，不会重做。${this.describe(twin)}${twin.note ? `（${twin.note}）` : ""}${twin.state === "card" ? "。卡在他眼前，不用再交" : ""}${repeats && twin.state === "done" ? `\n当时的结果：${this.d.journal.receiptOf(twin.id)}` : ""}` };
    const unclear = repeats ? undefined : same.find(row => row.state === "unclear" || row.state === "started");
    if (unclear && turn.from !== "owner") throw new Refused(`A${unclear.id} 是一模一样的动作，还不知道做成了没有。先用 check_action 查，查不清就问主人`);
    const card = same.find(row => row.state === "card");
    if (card && turn.from !== "owner") return { text: `已经有一样的卡了。${this.describe(card)}` };

    // 先定好的动作，条件到了：参数一模一样才算批过，只管这一次。
    const planned = same.find(row => row.state === "waiting");
    const later = options.runAt !== undefined || !!options.condition;
    if (planned && !later) {
      if (options.ask) throw new Refused("已安排了一样的操作，请核对原安排，不要重复提交");
      if (planned.due_at !== null && turn.from !== "owner") return { text: `已经定好了，到时间会自己做。${this.describe(planned)}` };
      if (planned.due_at === null && !turn.deviceId) {
        this.set(planned.id, { state: "counting", due_at: clock.now(), latest_at: clock.now() + window(level), held: this.d.inbox.ownerUnread() ? 1 : 0 });
        return { text: this.answer(planned.id, turn), id: planned.id };
      }
    }

    const granted = action.confirmEach || turn.from === "owner" || unclear ? undefined : this.standingFor(action, args, turn);
    const saidAt = Math.min(...turn.mails.map(mail => mail.said_at)), stale = !!granted && this.tooOld(turn);
    const standing = stale ? undefined : granted;
    // 主人点晚了的那张卡：重新看过，还是同一件、一样轻重，就算批过，只管这一次。
    const seenAgain = action.confirmEach || later || !(action.staleAfter || action.moved) || (!turn.job && (turn.from === "other" || turn.from === "ai")) ? undefined
      : store.all<Pending>("select * from grants where state='agreed' and action=? and latest_at>? order by id desc", name, clock.now()).find(row => { const was = JSON.parse(row.args) as Record<string, unknown>; return this.causeOf(row).job === turn.job && this.about(action, was) === this.about(action, args) && levelOf(action, was) === level; });
    // 替主人说的话，他点头的是那几个字，改了字就不算。
    const agreed = action.moved && seenAgain?.print !== print ? undefined : seenAgain;
    const way = action.confirmEach || unclear || options.ask ? "card" : standing || agreed ? "go" : this.byTable(action, args, turn);
    const now = clock.now(), about = this.about(action, args);
    const held = same.find(row => row.state === "counting" && row.held && row.todo === (todo ?? null));
    const confirmedBy = way === "countdown" && name === "job_code" && !later && !this.tooOld(turn) ? confirmedDispatch(store, turn, now, args, todo, card ?? held) : undefined;
    // 同一件事只留一张卡。明确同意后按原参数重交，也收掉已按住的原单。
    for (const old of [...(card ? [card] : []), ...(confirmedBy && held ? [held] : []), ...(seenAgain ? [seenAgain] : []), ...(planned && !later ? [planned] : []), ...store.all<Pending>("select * from grants where kind in ('once','later') and state='card' and action=? and print!=?", name, print)
      .filter(row => this.about(action, JSON.parse(row.args)) === about && ((todo !== undefined && row.todo === todo) || this.causeOf(row).mails.some(id => mails.includes(id))))]) if (!JSON.parse(old.spec).matterRef) this.set(old.id, { state: "void", note: "换成新的了" });
    const original = confirmedBy && (card ?? held);
    const cause: Cause = { confirmedBy, requestTurn: original ? this.causeOf(original).turn : undefined, ...(isDispatch(name) ? { dispatch: level === "irreversible" ? "release" : "local" } : {}), turn: turn.id, from: turn.from, name: turn.name, byOwner: byOwner(turn) || !!agreed, mails, words: this.d.inbox.words(mails), ...(agreed ? { approved: true } : {}), ...(turn.job ? { job: turn.job } : {}), ...(turn.hand ? { hand: turn.hand, deviceId: turn.deviceId } : {}) };
    const before = repeats ? undefined : store.get<{ at: number }>("select max(j.at) at from journal j join grants g on g.id=j.action where g.print=? and j.kind='receipt' and j.status='done'", print);
    const note = [unclear ? `A${unclear.id} 做过一次，结果不明，再做可能会重复` : before?.at ? `一模一样的动作 ${stamp(before.at)} 做成过一次` : "", standing ? `按长期授权 G${standing.id}` : "", stale ? `${turn.name} ${stamp(saidAt)} 说的，隔太久了，不按长期授权 G${granted!.id} 直接做` : "", options.ask ?? ""].filter(Boolean).join("；");
    // 凭一句话去动手的才核对：主人刚说的，或者有授权的人说的。
    const byWords = way !== "card" && !turn.hand && !!this.d.reallyAsked && (turn.from === "owner" || (!!standing && (turn.from === "other" || turn.from === "ai")));
    const id = store.insert("grants", {
      kind: later ? "later" : "once", action: name, args: JSON.stringify(args), print, state: way === "card" ? "card" : later ? "waiting" : "counting", cause: JSON.stringify(cause), todo, root: standing?.root,
      spec: JSON.stringify({ reply: options.reply, runAt: options.runAt, condition: options.condition, grant: standing?.id, mark: later ? undefined : action.mark?.(args) }),
      due_at: later && way !== "card" && options.runAt !== undefined ? Math.max(options.runAt, now + wait(level)) : agreed || cause.confirmedBy ? now : null,
      latest_at: way === "card" ? now + CARD_LIFE : later ? (options.runAt === undefined ? null : options.runAt + window(level)) : now + window(level),
      ...(agreed ? { shown_at: now } : {}),
      held: way !== "card" && !later && !((turn.job || turn.hand) && level === "change") && this.d.inbox.ownerUnread() ? 1 : 0, asked: byWords ? null : "yes", note, created_at: now, updated_at: now,
    });
    if (byWords) this.verify(id, cause.words);
    made?.(id);
    return { text: this.answer(id, turn), id };
  }

  private answer(id: number, turn: Turn): string {
    granted(turn, id);
    this.advance(this.row(id));
    this.d.changed();
    const row = this.row(id);
    const line = `${this.describe(row)}${row.note ? `（${row.note}）` : ""}`;
    turn.did.push(this.t === chinese ? line : this.forOwner(row) + (row.note ? this.t("（{0}）", this.ownerNote(row)) : ""));
    this.d.journal.add("did", { turn: turn.id, action: id, text: line });
    return row.state === "card" ? `${line}。${turn.from === "owner" || turn.job || turn.hand ? SEEN : UNSAID}` : `${line}。结果会另外来信。`;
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
    const work = this.d.reallyAsked!({ said, before: wordsBefore(this.d.store, row), action: `${this.preview(row)}${when}`, at: row.created_at }).catch(() => false).then(ok => {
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
  private toCard(id: number, note: string): void { this.set(id, { state: "card", asked: "yes", held: 0, shown_at: null, due_at: null, latest_at: this.d.clock.now() + CARD_LIFE, note }); }

  /** 那张表。原文是主人自己说过的字；看过的草稿是摆给主人看过的字。 */
  private byTable(action: Action, args: Record<string, unknown>, turn: Turn): "go" | "countdown" | "card" {
    const ownerNow = turn.from === "owner", level = levelOf(action, args);
    if (level === "look") return "go";
    if (level === "change") return ownerNow || (turn.followsUp && !action.ownerNowOnly) ? "go" : "card";
    if (!ownerNow) return "card";
    return level === "send" && !answering(turn) && !ownerHasSeen(this.d, action, args) ? "card" : "countdown";
  }

  /** 主人禁止了的就抛 Refused。只是看的不进关口，动手前也要先问这里。 */
  obey(action: Action, args: Record<string, unknown>): void { const ban = banOf(this.d.store, action, args); if (ban) throw new Refused(`主人禁止了这个动作（G${ban.id}：${ban.note}）。要解除得主人自己点`); }

  private standingFor(action: Action, args: Record<string, unknown>, turn: Turn): Pending | undefined {
    if (turn.from !== "other" && turn.from !== "ai" && turn.from !== "self") return undefined;
    return this.d.store.all<Pending>("select * from grants where kind='standing' and state='on' and action=? order by id desc", action.name).find(row => {
      const spec = JSON.parse(row.spec) as GrantSpec;
      return (!isDispatch(action.name) || levelOf(action, args) !== "irreversible" || this.causeOf(row).dispatch === "release")
        && senderMatches(spec, turn) && fitsAll(action, spec.args, args)
        // 授权里没提到的参数（例如后来才有的“在哪台电脑上”），不算授权过。
        && Object.entries(args).every(([key, value]) => value === undefined || key === action.amount || key in spec.args) && !overQuota(this.d, row, amountOf(action, args));
    });
  }

  /** 这封信引起的事，有没有卡在等主人点。 */
  cardFor(turn: Turn): boolean { return this.open().some(row => row.state === "card" && this.causeOf(row).mails.some(id => turn.mails.some(mail => mail.id === id))); }
  private tooOld(turn: Turn): boolean { return this.d.clock.now() - Math.min(...turn.mails.map(mail => mail.said_at)) > GRANT_FRESH; }
  /** 这一回合这个人用得上的长期授权。话隔太久了，就用不上。 */
  grantsOf(turn: Turn): Pending[] {
    if (this.tooOld(turn)) return [];
    return this.d.store.all<Pending>("select * from grants where kind='standing' and state='on' order by id").filter(row => !this.d.actions.get(row.action)?.confirmEach && senderMatches(JSON.parse(row.spec), turn));
  }

  /** 起草长期授权。主人在卡上点了才生效；只是收紧的，主人说了马上生效。 */
  draftGrant(spec: GrantSpec, turn: Turn, replaces?: number): string {
    this.alive(turn);
    if (!byOwner(turn)) throw new Refused("长期授权只能由主人提出来");
    const action = this.action(spec.action);
    if (action.level === "look") throw new Refused("只是看，用不着授权");
    if (action.confirmEach || action.deviceApproval) throw new Refused("这个动作要逐条确认，不能在这里开长期授权");
    const missing = (action.params.required ?? Object.keys(action.params.properties)).filter(key => key !== action.amount && !spec.args?.[key]);
    if (!spec.who?.length) missing.push("who");
    if (!(spec.times >= 1)) missing.push("times");
    if (!["day", "week", "month"].includes(spec.period)) missing.push("period");
    if (parseTime(`${spec.until} 00:00`) === undefined) missing.push("until");
    if (action.amount) for (const key of ["amount_max", "amount_total"] as const) if (!((spec[key] ?? 0) > 0)) missing.push(key);
    if (missing.length) throw new Refused(`授权要写全才能生效，还缺：${missing.join("、")}`);
    spec = { ...bindSenders(this.d.store, spec, !!this.d.simulated), until: dayKey(parseTime(`${spec.until} 00:00`)!), args: action.tidy?.(spec.args) ?? spec.args };
    const old = replaces === undefined ? undefined : this.row(replaces);
    if (replaces !== undefined && (old?.kind !== "standing" || !["on", "paused"].includes(old.state))) throw new Refused(`没有还在用的 G${replaces}`);
    const now = this.d.clock.now();
    const direct = !!old && (!isDispatch(action.name) || !!this.causeOf(old).dispatch) && turn.from === "owner" && tighter(JSON.parse(old.spec), spec, action.strict);
    return this.d.store.tx(() => {
      const id = this.d.store.insert("grants", {
        kind: "standing", action: spec.action, args: JSON.stringify(spec.args), spec: JSON.stringify({ ...spec, replaces }), state: direct ? "on" : "card", note: spec.why,
        cause: JSON.stringify({ ...(isDispatch(action.name) ? { dispatch: "release" } : {}), turn: turn.id, from: turn.from, name: turn.name, byOwner: true, mails: turn.mails.map(mail => mail.id), words: "" } satisfies Cause),
        latest_at: now + CARD_LIFE, created_at: now, updated_at: now,
      });
      this.set(id, { root: old?.root ?? id }); granted(turn, id);
      if (direct) this.set(old.id, { state: "off" });
      this.advance(this.row(id));
      const line = `${this.describeGrant(this.row(id))}`;
      turn.did.push(this.describeGrant(this.row(id), this.t));
      this.d.journal.add("did", { turn: turn.id, text: line });
      return direct ? `${line}。只是收紧，已经生效` : `${line}。主人在卡上点了才生效，聊天里说好不算`;
    });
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
    if (!["on", "paused", ...(state === "on" ? [] : ["card"])].includes(row.state)) throw new Refused(`G${id} 现在不能这样改`);
    if (state === "on" && this.d.actions.get(row.action)?.deviceApproval) throw new Refused("恢复这类权限需要在已配对设备上重新确认");
    this.set(id, { state: row.state === "card" ? "void" : state }); // 没点过的卡只能收起，不能停了再开
    this.d.changed();
    return this.describeGrant(this.row(id), this.t);
  }

  /** 主人说以后都不许做的。只有主人说了算，马上生效。 */
  forbid(name: string, args: Record<string, string>, why: string, turn: Turn): string {
    this.alive(turn);
    if (turn.from !== "owner") throw new Refused("只有主人能定禁止项");
    args = this.action(name).tidy?.(args) ?? args;
    const now = this.d.clock.now();
    const id = this.d.store.insert("grants", { kind: "ban", action: name, args: JSON.stringify(args), state: "on", note: why, created_at: now, updated_at: now });
    const line = this.describeGrant(this.row(id));
    turn.did.push(this.describeGrant(this.row(id), this.t));
    return line;
  }

  describeGrant(row: Pending, t = chinese): string { return permission(row, this.d.actions.get(row.action), t); }
  private get t() { return this.d.translate?.() ?? chinese; }
  ownerNote(row: Pending) { return this.t === chinese ? row.note : ownerNote(row, this.t); }
  private forOwner(row: Pending) { return this.t === chinese ? this.describe(row) : ownerAction(this, row, this.t, this.d.clock.now()); }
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

  private advance(row: Pending, looked = false): void {
    if (this.d.recoveryAllows && !this.d.recoveryAllows(row)) return;
    const { clock, store } = this.d;
    const action = this.d.actions.get(row.action);
    if (row.state === "card" && !allowDraft(this.d, row)) return;
    const now = clock.now();
    if (row.latest_at !== null && now >= row.latest_at) {
      const waited = this.waiting.has(row.id);
      this.set(row.id, { state: "late" });
      if (row.kind !== "standing" && !waited) this.report(row, row.state === "card" ? "这张卡放了三天主人没点，过期了。没点不等于不同意" : "过了最晚开始时间，没有做。还要不要做，先问主人");
      return;
    }
    if (!action) return;
    if (action.confirmEach && (row.state === "counting" || row.state === "waiting") && !this.causeOf(row).approved) {
      this.toCard(row.id, "需要逐条确认"); this.set(row.id, { root: null }); return;
    }
    if (!row.shown_at) {
      // 只有尚未定下开工时间的动作才从显示时开始倒数。明确同意的派单不等窗口。
      const seen = this.d.show(row);
      const delay = row.root ? 0 : wait(levelOf(action, JSON.parse(row.args)));
      const starts = row.state === "counting" && row.kind === "once" && row.due_at === null && (seen || !delay);
      if (seen || starts) this.set(row.id, { ...(seen ? { shown_at: now } : {}), ...(starts ? { due_at: now + delay } : {}) });
      row = this.row(row.id);
    }
    // 先定好的说的时候就摆出来过，到点照做，不管这会儿有没有人看着。
    if (row.state === "waiting" && row.asked === "yes" && row.due_at !== null && now >= row.due_at) {
      this.set(row.id, { state: "counting" });
      row = this.row(row.id);
    }
    if (row.state !== "counting" || row.held || row.asked !== "yes" || row.due_at === null || now < row.due_at) return;
    // 动手前最后看一眼：主人又说话了就先按住。
    const args = JSON.parse(row.args) as Record<string, unknown>;
    // 子 agent 在后台改的、主人在页面上亲手点的不按：他说的话多半跟它无关，要停有停止。
    const { job, hand, deviceId } = this.causeOf(row);
    if (deviceId && row.kind === "once" && wait(levelOf(action, args)) && !row.shown_at) return;
    if (this.d.inbox.ownerUnread() && !((job || hand) && levelOf(action, args) === "change")) { this.set(row.id, { held: 1 }); return; }
    if (!looked && this.lookFirst(row, action, args)) return;
    // 一个短事务：没取消、没叫停、额度够，才记下“开始”并占住额度。
    const claimed = store.tx(() => {
      const fresh = this.row(row.id);
      if (fresh.state !== "counting" || fresh.held || !allowDraft(this.d, fresh)) return false;
      if (fresh.root) {
        const grant = this.row((JSON.parse(fresh.spec) as { grant?: number }).grant ?? 0);
        const over = !grant || grant.root !== fresh.root || grant.action !== fresh.action ? "找不到当时的授权"
          : grant.state !== "on" ? "授权停了" : !stillBound(store, JSON.parse(grant.spec), this.causeOf(fresh)) ? "来信账号和授权对不上"
          : overQuota(this.d, grant, amountOf(action, args));
        if (over) { this.toCard(row.id, over); this.set(row.id, { root: null }); return false; }
        this.d.announce(this.t("按长期授权 G{0}（{1}提的）：{2}", grant.id, this.causeOf(fresh).name, this.preview(row, this.t)));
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
  /** 替主人说话以前，再看一眼对方那边有没有新话。他当面交代的、先定好时间的不看。返回 true 是去看了，看完自己接着走。 */
  private lookFirst(row: Pending, action: Action, args: Record<string, unknown>): boolean {
    const { mark, matterRef } = JSON.parse(row.spec) as { mark?: number; matterRef?: string }, cause = this.causeOf(row);
    if (!action.moved || mark === undefined || (cause.byOwner && !cause.approved)) return false;
    if (this.looking.has(row.id)) return true;
    this.looking.add(row.id);
    const work = action.moved(args, mark, !!matterRef).catch(() => matterRef ? "没有核实到最新会话" : undefined).then(why => {
      this.looking.delete(row.id);
      if (this.d.dead()) return;
      const now = this.row(row.id);
      if (now.state !== "counting" || !allowDraft(this.d, now, !!why)) return;
      why ??= changedReply(this.d.store, action, now.spec);
      if (!why) return this.advance(now, true);
      this.d.announce(this.t("先没做，那边有新情况，我重新看一眼：{0}", this.preview(now, this.t)));
      if (cause.approved && !action.confirmEach) return this.handBack(now, `主人点了同意，但没有做：${why}。先看看那边最新的情况。还是原来这句合适，就用一模一样的参数再交一次，会直接做，只这一次；要改字就是新的一张卡；用不着了就算了`);
      const text = `没有做：${why}。先看看那边最新的情况，再定还要不要做`;
      this.set(now.id, { state: "failed", note: text });
      if (!this.waiting.has(now.id)) this.report(now, text);
      this.d.changed();
    }).finally(() => this.inflight.delete(work));
    this.inflight.add(work);
    return true;
  }
  /** 主人点过头，但情况可能变了：交回去重新看，看过再交就算批过，只这一次。 */
  private handBack(row: Pending, text: string): void {
    this.set(row.id, { cause: JSON.stringify({ ...this.causeOf(row), byOwner: true, approved: true }), latest_at: this.d.clock.now() + AGREED, note: text, state: "agreed" });
    if (row.todo) this.d.store.run("update todos set by_owner=1 where id=?", row.todo);
    if (!this.waiting.has(row.id)) this.report(this.row(row.id), text);
    this.d.changed();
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
      const detail = this.d.journal.ownerReceipt(row, receipt.text, this.t);
      this.d.announce(this.t("{0}：{1}", this.t(receipt.ok ? "做成了" : "没做成"), this.preview(row, this.t)) + (detail ? this.t("（{0}）", brief(detail)) : ""));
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
    recoverGrants(this.d, id => this.lost(id, "中途断电重启"));
    // 核对到一半断了，当作没答上来。
    for (const row of this.d.store.all<Pending>("select * from grants where state in ('counting','waiting') and asked is null")) this.toCard(row.id, "没来得及核对那句话");
    // 倒计时期间断过电，主人眼前那个倒数已经没了，重新摆出来再数；最晚开始时间不往后推。
    for (const row of this.d.store.all<Pending>("select * from grants where kind='once' and state='counting'")) this.set(row.id, again(row, this.d.clock.now()));
  }

  async check(id: number, turn: Turn): Promise<string> {
    const row = this.find(id);
    if (row.state !== "unclear") return this.describe(row);
    const result = await this.d.actions.get(row.action)?.check?.(`A${id}`) ?? "unknown";
    this.alive(turn);
    const current = this.find(id);
    if (current.state !== "unclear") return this.describe(current);
    if (result === "unknown") return `A${id} 还是查不清：${this.preview(row)}。照实告诉主人，由主人决定`;
    this.settle(id, { ok: result === "done", text: result === "done" ? "事后查到，确实做成了" : "事后查到，没有做成" }, turn);
    turn.did.push(this.t("查清了 A{0}：{1}", id, this.t(result === "done" ? "做成了" : "没做成")));
    return this.describe(this.row(id));
  }

  /** 主人一开口，正在数的都停住，等它读完再决定。 */
  holdTurn(turnId: number): void {
    this.d.store.run("update grants set held=1, updated_at=? where state='counting' and json_extract(cause,'$.turn')=?", this.d.clock.now(), turnId);
  }
  ownerSpoke(): void { this.d.store.run("update grants set held=1 where state='counting'"); }

  release(id: number, turn: Turn): string {
    this.alive(turn);
    const row = this.find(id);
    if (turn.from !== "owner") throw new Refused("只有主人说话的回合里才能放行按住的动作");
    if (row.state !== "counting") throw new Refused(this.describe(row));
    const action = this.action(row.action), cause = this.causeOf(row), now = this.d.clock.now();
    if (cause.hand && cause.hand !== "网页" && !cause.deviceId) throw new Refused("旧倒数找不到发起设备，请取消后重新操作");
    const args = JSON.parse(row.args), delay = wait(levelOf(action, args));
    const confirmedBy = row.action === "job_code" && row.held && !action.confirmEach && !this.tooOld(turn) && confirmedDispatch(this.d.store, turn, now, args, row.todo ?? undefined, row);
    const timing: Record<string, string | number | null> = confirmedBy ? { due_at: now, cause: JSON.stringify({ ...cause, confirmedBy }) }
      : cause.deviceId || (row.kind === "once" && !row.root && delay > 0) ? again(row, now) : { due_at: now + delay };
    this.set(id, { held: this.d.inbox.ownerUnread() ? 1 : 0, ...timing });
    this.advance(this.row(id));
    turn.did.push(this.t("放行 A{0}", id));
    return this.describe(this.row(id));
  }

  /** 取消、叫停、收起草稿。直接绑定这一个动作，不经过模型也能按。 */
  cancel(id: number, why: string): string {
    const row = this.find(id);
    const cut = row.state === "started" ? this.cuts.get(id) : undefined;
    if (cut) { cut.abort(); return this.t("A{0} 正在做，叫停了，可能已经做了一半：{1}", id, this.preview(row, this.t)); }
    if (row.state === "started" || row.state === "unclear") return this.t("A{0} 已经在路上了，拦不住，可能已经做成。先用 check_action 查结果", id);
    if (!["counting", "card", "waiting", "agreed"].includes(row.state)) return this.t("A{0} 用不着取消：{1}", id, this.forOwner(row));
    this.set(id, { state: "void", note: why });
    if (row.state === "agreed") this.d.store.run("update inbox set state='done', done_at=? where who='result' and state='new' and name=?", this.d.clock.now(), `动作 A${id}`); // 叫它再交一次的那封信
    this.d.changed();
    return this.t("A{0} 取消了，没有做：{1}", id, this.preview(row, this.t));
  }

  /** 主人在卡上点了。只管卡上写明的这一次。 */
  approve(id: number, approvedDevice?: string): boolean {
    const row = this.row(id);
    if (row?.state !== "card" || !allowDraft(this.d, row)) return false;
    const now = this.d.clock.now();
    const action = this.action(row.action);
    if (action.deviceApproval && (!approvedDevice || row.latest_at !== null && now >= row.latest_at)) return false;
    if (row.kind === "standing") {
      const { replaces } = JSON.parse(row.spec) as { replaces?: number };
      const cause = action.deviceApproval ? JSON.stringify({ ...this.causeOf(row), approved: true, approvedDevice }) : row.cause;
      this.d.store.tx(() => { this.set(id, { state: "on", cause }); if (replaces !== undefined) this.set(replaces, { state: "off" }); });
      this.d.announce(this.t("生效了：{0}", this.describeGrant(this.row(id), this.t)));
      this.d.changed();
      return true;
    }
    const level = levelOf(action, JSON.parse(row.args));
    const plan = JSON.parse(row.spec) as { runAt?: number; condition?: string };
    if (row.kind === "once" && action.staleAfter && now - row.created_at > action.staleAfter) {
      this.handBack(row, `主人点了同意。不过这张卡放了 ${Math.round((now - row.created_at) / MINUTE)} 分钟，情况可能变了，没有照搬。先重新看一眼，还是这件事，就用同样的 what 和 level 再交一次，会直接做，只这一次`);
      return true;
    }
    this.d.store.tx(() => {
      const cause = { ...this.causeOf(row), byOwner: true, approved: true, ...(action.deviceApproval && approvedDevice ? { approvedDevice } : {}) };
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

  describe(row: Pending): string { return describePending(row, this.preview(row), this.d.clock.now(), this.d.actions.get(row.action)?.confirmEach); }

  preview(row: { action: string; args: string }, t = chinese): string { return this.d.actions.get(row.action)?.preview(JSON.parse(row.args), t) ?? row.action; }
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
