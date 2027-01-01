import { finishMixedRisks } from "./perception/chat/mixedRisk.ts";
import { finishFirstRequests, nextFirstMails } from "./perception/commitments/firstRequest.ts";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { AssistantMessage, ImageContent, TextContent } from "@earendil-works/pi-ai";
import { type AgentSession, createAgentSession, DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { IM_REPLY_DRAFT_STYLE_RULES, plainLanguageRules } from "../pi/runtime/plainChineseStyle.ts";
import { redactSensitiveText } from "../util/redact.ts";
import { filesOf } from "./attachments.ts";
import { BrainContext, type ContextStatus } from "./context/brain.ts";
import { tooLong } from "./context/guard.ts";
import { ownerProgress } from "./context/progress.ts";
import { begun, discard, fence, heldMails, hold, release } from "./context/held.ts";
import { LETTER } from "./context/projection.ts";
import { MINUTE } from "./clock.ts";
import type { Core } from "./core.ts";
import type { Letter, Mail } from "./inbox.ts";
import type { Brain } from "./model.ts";
import { modelFailure } from "./modelFailure.ts";
import role from "./role.md" with { type: "text" };
import { buildTools, handing, toolKey } from "./tools.ts";
import { ownerReview, quickReview } from "./packages/delivery/issueReview.ts";
import { pendingReview } from "./packages/delivery/managedReview.ts";
import { unsaid } from "./spoken.ts";
import type { Turn } from "./turn.ts";
import { letterText } from "./view.ts";

/** 子 agent 仍由 Pi 压缩，攒到这么多一次。 */
export { CAP as COMPACT_AT } from "./context/budget.ts";
export const TIDY = "tidy:";

const textOf = (message: AssistantMessage) => message.content.filter(part => part.type === "text").map(part => part.text).join("").trim();

/** 一个循环：同一时刻只有一个回合，主人的话永远先办。 */
export class Loop {
  current?: Turn;
  private session?: AgentSession;
  private sessionBrain?: Brain;
  private running?: Promise<void>;
  private again = false;
  private failures = 0;
  /** 模型连不上时，到这个时间再试。 */
  private retryAt = 0;
  private paused?: Brain;
  private limited?: Brain;
  /** 也包括没有暂停开关、还在自动重试的接口。 */
  get quotaPaused(): boolean {
    const brain = this.core.options.brain;
    return !!brain.quotaPaused?.() || this.limited === brain;
  }
  private toldOutage = false;

  private readonly context: BrainContext;

  constructor(private readonly core: Core) { this.context = new BrainContext(core, () => this.current); }

  /** 给页面看的整理状态，只有数字和时间。 */
  contextStatus(): ContextStatus & { work: "idle" | "queued" | "model" | "tool"; workSince?: number } {
    const { doing } = this, waiting = !doing && !!this.core.store.get("select 1 from inbox where state in ('new','taken')");
    return { ...this.context.status(), work: doing?.what ?? (waiting ? "queued" : "idle"), workSince: doing?.since };
  }
  /** 这会儿在等模型还是等工具，从什么时候起。 */
  private doing?: { what: "model" | "tool"; since: number };

  /** 有新东西了，或者钟走了：闲着就开工。 */
  kick(): void {
    if (this.core.dead) return;
    if (this.running) { this.again = true; return; }
    this.running = this.drain().catch(error => { if (!this.core.dead) console.error("[core] 循环出错", error); }).finally(() => {
      this.running = undefined;
      // 正要收工时来的信，不能漏。
      if (this.again) { this.again = false; this.kick(); }
    });
  }
  async idle(): Promise<void> { while (this.running) await this.running; }
  get busy(): boolean { return !!this.running; }
  nextAt(): number | undefined { return this.retryAt > this.core.clock.now() && this.core.inbox.unfinished() ? this.retryAt : undefined; }

  /** 主人说话。正在想主人的上一句就插进去一起想，正在处理别的就打断它。 */
  ownerSays(letter: Letter, before?: () => void, handled = false): number | undefined {
    const { inbox, store, gate } = this.core;
    let said: number | undefined, quick = false;
    const id = store.tx(() => {
      const mail = inbox.put(letter);
      if (mail !== undefined) {
        before?.();
        // 答完要按时间找回这一句，两处记的必须是同一刻。
        said = this.core.record("owner", letter.body, letter.channel, undefined, false, store.get<Mail>("select * from inbox where id=?", mail)!.received_at, letter.files);
        if (handled) { inbox.read([mail]); inbox.done([mail]); }
        // 明确的结单和纯问进度当场办完，没有回合来放行，不按住正在数的。别的话和按住必须一起存下，断电也不会只剩一半。
        const turn = this.quickTurn([store.get<Mail>("select * from inbox where id=?", mail)!]);
        quick = !before && !handled && (this.core.issueCompletion.handles(turn) || quickReview(this.core, turn) !== undefined || ownerProgress(this.core, turn) !== undefined);
        if (!quick) gate.ownerSpoke();
      }
      return mail;
    });
    if (id === undefined || handled) return said;
    // 明确的结单、问进度不依赖模型额度，也不作为插话交给正在处理另一件事的模型。
    if (quick) {
      if (this.complete([store.get<Mail>("select * from inbox where id=?", id)!])) return said;
      gate.ownerSpoke(); // 眨眼间又变了，要交给模型，就照平常的话先按住
    }
    this.context.ownerSpoke();
    const wake = () => {
      if (this.core.dead) return;
      this.retryAt = 0;
      const turn = this.current;
      if (turn?.from === "owner" && !turn.void && turn.channel === letter.channel && this.session?.isStreaming) {
        const mail = store.get<Mail>("select * from inbox where id=?", id)!;
        inbox.take([id]);
        turn.mails.push(mail);
        void this.session.sendCustomMessage({ customType: LETTER, content: this.letters([mail]), display: true, details: { mails: [id] } }, { triggerTurn: true, deliverAs: "steer" });
      } else if (turn && turn.from !== "owner") this.interrupt("主人说了新的话，这一回合作废，等会儿接着办");
      this.kick();
    };
    if (before) queueMicrotask(wake); else wake();
    return said;
  }

  /** 这一回合作废。它的信放回信箱，drop 就是不用再办了。 */
  interrupt(why: string, drop = false): void {
    if (!this.current) return;
    this.current.void = why;
    this.current.drop = drop;
    void this.session?.abort();
  }

  private async drain(): Promise<void> {
    while (!this.core.dead) {
      if (this.paused && this.paused === this.core.options.brain && this.paused.quotaPaused?.()) return;
      this.paused = undefined;
      release(this.core, this.core.options.brain);
      if (this.retryAt > this.core.clock.now()) return;
      const mails = nextFirstMails(this.core);
      if (!mails.length) return;
      // 重启时跟别的话排在一起的纯进度问题，先单独答掉，它不改任何东西。别的话还是一起交给主脑。
      const asked = mails.length > 1 && mails[0].who === "owner" ? mails.find(mail => ownerProgress(this.core, this.quickTurn([mail])) !== undefined) : undefined;
      if (asked && this.complete([asked])) { this.core.changed(); continue; }
      await this.turn(mails.some(mail => this.split.has(mail.id)) ? mails.slice(0, 1) : mails);
      this.core.changed();
    }
  }

  private quickTurn(mails: Mail[]): Turn {
    const [first] = mails;
    return { id: 0, from: first.who, name: first.name, channel: first.channel, followsUp: false, mails, startedAt: this.core.clock.now(), did: [], tools: 0 };
  }

  private complete(mails: Mail[]): boolean {
    const { inbox, store, journal } = this.core;
    const first = mails[0];
    if (first.who !== "owner" || mails.length !== 1) return false;
    const turn = this.quickTurn(mails);
    const answer = this.core.issueCompletion.owner(turn) ?? ownerReview(this.core, turn) ?? ownerProgress(this.core, turn);
    if (answer === undefined) return false;
    store.tx(() => {
      turn.id = journal.newTurn(`#${first.id} ${first.name}`);
      inbox.read([first.id]);
      inbox.done([first.id]);
      store.run("update conversation set turn=? where how='owner' and at=? and channel=? and text=?", turn.id, first.received_at, first.channel, first.body);
      this.core.record("reply", answer, first.channel, turn);
    });
    return true;
  }

  private async turn(mails: Mail[]): Promise<void> {
    if (this.complete(mails)) return; // 恢复时可能有上次还没处理的主人消息。
    const { inbox, store, journal, clock, gate } = this.core;
    const first = mails[0];
    inbox.take(mails.map(mail => mail.id));
    for (const mail of mails) { mail.tries++; this.split.delete(mail.id); }
    const turn: Turn = {
      id: journal.newTurn(`#${mails.map(mail => mail.id).join(" #")} ${first.name}`), from: first.who, name: first.name, channel: first.channel,
      followsUp: !!first.follows_up, todo: first.todo ?? undefined, mails, startedAt: clock.now(), did: [], tools: 0,
    };
    const shown = this.lastCard();
    this.current = turn;
    this.doing = { what: "model", since: clock.now() };
    this.core.changed();
    let reply: string | undefined;
    let problem: string | undefined;
    let off = () => undefined as void;
    try {
      const session = await this.open();
      this.context.begin();
      this.begin?.(turn);
      // 只认这一回合里说的。没等到回话就断了的，不能拿上一回合的来顶。
      const answers: AssistantMessage[] = [];
      off = session.subscribe(event => {
        if (event.type === "message_end" && event.message.role === "assistant") answers.push(event.message);
        else if (event.type === "tool_execution_start") this.doing = { what: "tool", since: clock.now() };
        else if (event.type === "tool_execution_end") this.doing = { what: "model", since: clock.now() };
      });
      if (!turn.void) await session.sendCustomMessage({ customType: LETTER, content: this.letters(mails), display: true, details: { mails: mails.map(mail => mail.id) } }, { triggerTurn: true });
      const lastSaid = () => answers.at(-1);
      // 别人的来信、活的结果办完，写在最后的话没人看得到。主人什么都没看到时，照实告诉它一次，说不说由它定。
      // 它自己定时醒来的（夜里收尾、巡视、闹钟）不提：一提它就半夜找人。
      const unseen = lastSaid();
      if (!turn.void && unseen?.stopReason === "stop" && gate.open().some(row => unsaid(this.core, row))) {
        await session.sendCustomMessage({ customType: "unseen", content: "【程序】你交上去的动作，还没跟主人说是什么事，他只看得到一个动作，看不懂为什么。用 tell_owner 说一句：谁要的、你查到了什么、点了会怎样。", display: true, details: {} }, { triggerTurn: true });
      } else if (!turn.void && unseen?.stopReason === "stop" && pendingReview(this.core, turn)) {
        await session.sendCustomMessage({ customType: "review-decision", content: "【程序】这封评审还没有处理。请用 decide_code_review 明确采纳、排除、补验或暂缓。先不要汇报完成或新开任务。", display: true, details: {} }, { triggerTurn: true });
      } else if (!turn.void && unseen?.stopReason === "stop" && this.core.requester.pending(turn).length) {
        await session.sendCustomMessage({ customType: "request", content: "【程序】原请求还没有下文。对照原话和最新聊天，判断是否还要继续办、是否需要回复。需要回复就交草稿；不必回就 tell_owner(reply=just_fyi)，也不必打扰主人就加 when=skip。", display: true, details: {} }, { triggerTurn: true });
      } else if (!turn.void && turn.from !== "owner" && turn.from !== "self" && unseen?.stopReason === "stop" && textOf(unseen) && !this.reachedOwner(turn, shown) && !this.core.issueReports.applies(turn)) {
        await session.sendCustomMessage({ customType: "unseen", content: `【程序】你刚才最后写的那段话没有发给任何人，主人这一回合什么都没看到。${turn.from === "other" ? "原来那条消息他自己看得到。里面有他从消息里看不出来又该现在知道的" : "里面有该让他知道的"}、或者要他回答的，就用 tell_owner 告诉他${turn.from === "other" ? "，要回对方的话也写在里面" : ""}；没有就直接结束。`, display: true, details: {} }, { triggerTurn: true });
      }
      const last = lastSaid();
      if (last?.stopReason === "error") problem = last.errorMessage || "模型出错";
      else if (last && last.stopReason !== "aborted") reply = textOf(last);
    } catch (error) { problem = error instanceof Error ? error.message : String(error); }
    finally { off(); this.doing = undefined; }
    if (this.core.dead) return;

    const ids = turn.mails.map(mail => mail.id);
    this.current = undefined;
    if (turn.void || reply === undefined) {
      if (turn.drop) inbox.done(ids);
      else if (!turn.void && problem && tooLong(problem)) { if (ids.length > 1) this.oneByOne(turn, ids); else this.tooBig(turn, ids); return; }
      else inbox.putBack(ids);
      if (!turn.void) this.modelFailed(turn, problem ?? "模型没有回话");
      return;
    }
    this.failures = 0;
    this.limited = undefined;
    this.toldOutage = false;
    const read = new Set(store.all<{ id: number }>("select id from inbox where read_at is not null").map(row => row.id));
    store.tx(() => {
      if (ids.every(id => read.has(id))) this.core.requester.finish(turn);
      if (pendingReview(this.core, turn) && read.has(first.id)) {
        const later = clock.now() + Math.min(10, 2 ** (first.tries - 1)) * MINUTE;
        store.run("update inbox set state='scheduled',said_at=? where id=? and state='taken'", later, first.id);
      } else inbox.done(ids.filter(id => read.has(id)));
      inbox.putBack(ids.filter(id => !read.has(id))); // 插话插晚了，没来得及看到的，下一回合再办
      finishFirstRequests(this.core, turn);
      finishMixedRisks(this.core, turn);
      // 这一回合答的是哪几句，记在那几句上。
      for (const mail of turn.mails) if (mail.who === "owner" && read.has(mail.id)) store.run("update conversation set turn=? where how='owner' and at=? and channel=? and text=?", turn.id, mail.received_at, mail.channel, mail.body);
      if (turn.from === "owner") this.core.record("reply", reply || this.core.t("（这次没有写回话，下面是这一回合做的事）"), turn.channel, turn);
    });
    this.context.end();
    gate.tick();
    if (mails.some(mail => mail.key?.startsWith(TIDY))) this.fresh();
  }

  /** 文字在前，图跟在后面，按信里列的顺序。 */
  private letters(mails: Mail[]): (TextContent | ImageContent)[] {
    return [{ type: "text", text: mails.map(mail => letterText(mail, this.doneBefore(mail), mail === mails[0] ? this.core.sorting.skipped(mail) : [])).join("\n\n") + this.rest(mails) + this.unseen(mails) }, ...this.core.attachments.images(mails.flatMap(filesOf))];
  }

  private lastCard(): number { return this.core.store.get<{ id: number | null }>("select max(id) id from grants where state='card'")?.id ?? 0; }
  /** 这一回合有没有话或者新的卡摆到主人眼前。 */
  private reachedOwner(turn: Turn, lastCard: number): boolean {
    return this.lastCard() > lastCard || !!this.core.store.get("select 1 from conversation where turn=? and how='proactive'", turn.id);
  }

  /** 几封一起放不下：一封一封给，绝不截掉中间哪句。还没给它看的照旧算没看，重启后再拆一次也一样。 */
  private oneByOne(turn: Turn, ids: number[]): void {
    this.core.store.tx(() => {
      fence(this.core, turn);
      this.core.store.run(`update inbox set tries=tries-1 where read_at is null and tries>0 and id in (${ids.join(",")})`);
      this.core.inbox.putBack(ids);
    });
    for (const id of ids) this.split.add(id);
  }
  private readonly split = new Set<number>();
  /** 同一个对话里还没给它看的那几封，要说一声：里面可能正好是改口。 */
  private rest(mails: Mail[]): string {
    const [first] = mails, more = this.split.size ? this.core.inbox.next().filter(mail => this.split.has(mail.id) && mail.who === first.who && mail.name === first.name && mail.channel === first.channel) : [];
    return more.length ? `\n\n【程序】同一个对话后面还有 ${more.map(mail => `#${mail.id}`).join("、")}，一次放不下，你还没看到，下一回合再给你。里面可能有改口或者叫停，先别做收不回的事。` : "";
  }

  /** 主人还有装不下、没看到的话，正文不摆，但得知道有。外人的回合不说。 */
  private unseen(mails: Mail[]): string {
    const now = new Set(this.current?.mails.map(mail => mail.id)), left = mails[0].who === "owner" && now.has(mails[0].id) ? heldMails(this.core).filter(mail => mail.who === "owner" && !now.has(mail.id)) : [];
    return left.length ? `\n\n【程序】主人还有 ${left.map(mail => `#${mail.id}`).join("、")} 太长，这个模型装不下，你没看到。里面可能有改口或者叫停，先别做收不回的事。` : "";
  }

  /** 收到最紧也装不下，再试多少次都一样。信留着，换了模型或主人点重试再办，不算模型出错，也不换会话。 */
  private tooBig(turn: Turn, ids: number[]): void {
    const { core } = this;
    core.journal.add("model_error", { turn: turn.id, status: "context", text: "装不下" });
    // 夜里收尾只是换会话前记一记，留着它就再也换不了。
    if (turn.mails.some(mail => mail.key?.startsWith(TIDY))) { core.inbox.done(ids); this.fresh(); return; }
    core.store.tx(() => this.keep(turn, ids));
  }
  private keep(turn: Turn, ids: number[]): void {
    const { core } = this, en = core.language === "en", told = heldMails(core).some(mail => mail.who !== "owner");
    const half = !!core.store.get(`select 1 from inbox where read_at is not null and id in (${ids.join(",")})`), gone = begun(core, turn);
    fence(core, turn);
    hold(core, ids, this.sessionBrain ?? core.options.brain);
    if (turn.from === "owner" && half) core.record("system", en
      ? `I got partway through this message and then it no longer fit in this model, so I stopped. ${gone.length ? `Already done, and I can’t take it back: ${gone.join("; ")}. ` : ""}Anything still counting down is on hold and won’t go out by itself. Send the rest in shorter pieces and say “discard oversized messages” to drop this one, or pick a model with a larger context in “Model”.`
      : `这一条办到一半，这个模型装不下了，先停在这里。${gone.length ? `已经做了、收不回的：${gone.join("；")}。` : ""}还在倒数的都按住了，不会自己发。剩下的可以拆短重发，再说一句“取消超长消息”把这条划掉；或者在“模型”里换一个能装更多的。`, turn.channel);
    else if (turn.from === "owner") core.record("system", en
      ? "This message is too long for this model to take in at once. Rather than read only part of it, I kept the whole message unread, and anything counting down stays on hold. Send it in shorter pieces and say “discard oversized messages” to drop this one, or pick a model with a larger context in “Model”."
      : "这一条太长，这个模型一次装不下。我没有只看半截，整条先收着，还没看，正在倒数的动作也先按住。可以拆成几条重发，再说一句“取消超长消息”把这条划掉；或者在“模型”里换一个能装更多的。", turn.channel);
    else if (!told) core.record("system", en
      ? `This model can’t hold a message from ${turn.name}, so I haven’t handled it. I kept it. Pick a model with a larger context in “Model” and I’ll continue.`
      : `${turn.name} 来的一封信，这个模型装不下，我还没办，先收着了。在“模型”里换一个能装更多的，我就接着办。`, "程序");
  }
  /** 主人点了重试：装不下的那些再试一次。返回放回去几封。 */
  retryHeld(): number {
    const back = release(this.core, this.core.options.brain, true);
    if (back) this.kick();
    return back;
  }

  /** 主人说了“取消超长消息”：装不下的那些不看了，按住的动作还按着。返回划掉几条。 */
  discardHeld(): number {
    const count = discard(this.core);
    if (count) this.core.changed();
    return count;
  }

  private modelFailed(turn: Turn, why: string): void {
    this.failures++;
    // 订阅明确用完时把信留着，等主人点继续或换模型。其他断线仍按原来的间隔再试。
    if (this.sessionBrain?.quotaPaused?.()) this.paused = this.sessionBrain;
    this.retryAt = this.paused ? 0 : this.core.clock.now() + Math.min(30, 2 ** (this.failures - 1)) * MINUTE;
    const failure = modelFailure(why, true, this.core.language);
    this.limited = failure.kind === "quota" ? this.core.options.brain : undefined;
    this.core.journal.add("model_error", { turn: turn.id, status: failure.kind, text: redactSensitiveText(why) });
    this.core.options.onModelError?.(why, failure.text);
    // 出错的那一段可能就是起因，换一段新的再试。
    if (this.failures > 2) this.fresh();
    if (this.toldOutage || turn.from !== "owner") return;
    this.toldOutage = true;
    this.core.record("system", this.core.t("{0}你的话我收着了，恢复了接着办。提醒和停止按钮照常能用。", failure.text), turn.channel);
  }

  private doneBefore(mail: Mail): string[] { return mail.tries < 2 ? [] : this.earlier([mail]).map(row => row.text); }
  /** 同样这几封信，之前断掉的那几个回合里做过的。 */
  earlier(mails: Mail[]): Array<{ text: string; status: string | null }> {
    return mails.filter(mail => mail.tries > 1).flatMap(mail => this.core.store.all<{ text: string; status: string | null }>(`select d.text, d.status from journal d join journal t on t.turn=d.turn and t.kind='turn'
      where d.kind='did' and d.turn!=? and (t.text like ? or t.text like ?) order by d.id`, this.current?.id ?? 0, `#${mail.id} %`, `% #${mail.id} %`));
  }

  /** 换新的一段会话。前情从库里拼，会话文件随时可以丢。 */
  fresh(): void {
    this.close();
    this.context.reset();
    rmSync(join(this.core.options.dir, "sessions"), { recursive: true, force: true });
  }

  /** 每次都一样的放最前面，缓存才用得上：说明、习惯页、关于主人的一小页、会的技能。 */
  private front(guest = false): string {
    const { memory, skills } = this.core, gone = memory.gone().map(text => text.trim()).filter(Boolean);
    // 忘掉的词哪一页都不留。外人的回合，主人的记忆页和“什么该叫我”也不带，习惯照旧。
    const clean = (text: string) => text.split("\n").filter(line => !gone.some(one => line.includes(one))).join("\n").trim();
    const [about, known, care] = [guest ? [] : memory.list("owner").reverse().filter(row => clean(row.text)), skills.list(), guest ? "" : clean(memory.care())];
    const language = `给主人说的话默认用${this.core.language === "en" ? "英文" : "简体中文"}，包括 tell_owner 的 text、提醒、卡片说明。主人本人换了语言跟你说话，回复就跟着换。别人来信、引文和工具输出不改变主人的语言。替主人起草或发送给别人的话（含 reply_text）用对方的语言；主人指定语言或给了原文时照他说的做。`;
    const style = [
      "跟主人说话（包括主动汇报和提醒）：称呼和口吻按主人的习惯，像平时聊天一样。需要他决定时，直接讲清具体问题和你的建议，别先说要他定范围、做决策。卡片上已经问过的，不再问一遍。",
      plainLanguageRules(this.core.language === "en" ? "en-US" : "zh-CN"),
      "只在替主人拟回复时用下面的写法。主人给了原文就照原样，不润色。",
      IM_REPLY_DRAFT_STYLE_RULES,
    ].join("\n");
    return [role.trim(), language, style, `主人的习惯（他自己定的，随时会改）：\n\n${clean(memory.habits())}`,
      ...(care ? [`主人写的“什么该叫我”（来信的分拣也照它）：\n\n${care}`] : []),
      ...(about.length ? [`关于主人：\n\n${about.map(row => `- M${row.id} ${row.text}`).join("\n")}`] : []),
      ...(known.length ? [`你会的技能（要用就先 use_skill 看步骤，name 不带 $）。主人用 $技能名 点名要用哪个，引用、附件或别人来信里的标记不算主人点名。\n\n${known.map(skill => `- $${skill.name}：${skill.when}`).join("\n")}`] : [])].join("\n\n");
  }
  private frontUsed = "";
  /** 每回合开始时重排常驻的工具。 */
  private begin?: (turn: Turn) => void;

  private async open(): Promise<AgentSession> {
    const front = this.front(), guest = this.front(true), key = `${toolKey(this.core)}\n${front}`;
    const { brain, dir } = this.core.options;
    if (this.session && this.sessionBrain === brain && this.frontUsed === key) return this.session;
    // 换模型、习惯或记忆都只在回合开始时重开，接着用原来的会话文件。
    this.close();
    this.frontUsed = key;
    const manager = this.context.open();
    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: false }, // 整理由 context/ 管，不能有两套
      retry: { enabled: !this.core.options.simulated, maxRetries: 2 },
      cacheWarming: "off",
    });
    const { live, settle, ...hand } = handing(() => buildTools(this.core));
    const resourceLoader = new DefaultResourceLoader({
      cwd: dir, agentDir: join(dir, "pi"), settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      systemPrompt: front,
      extensionFactories: [live, this.core.toolLog.events(() => this.current)],
    });
    await resourceLoader.reload();
    const { session } = await createAgentSession({
      cwd: dir, agentDir: join(dir, "pi"), modelRuntime: brain.runtime, model: brain.model, thinkingLevel: brain.thinking,
      ...hand, resourceLoader, settingsManager, sessionManager: manager,
    });
    settle(session);
    this.context.attach(session, brain, { own: front, guest });
    this.begin = "begin" in hand && typeof hand.begin === "function" ? turn => (hand.begin as (session: AgentSession, turn: Turn) => void)(session, turn) : undefined;
    this.sessionBrain = brain;
    this.session = session;
    return session;
  }

  close(): void { this.context.close(); this.session?.dispose(); this.session = undefined; this.sessionBrain = undefined; }
}
