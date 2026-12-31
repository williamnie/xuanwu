import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { getCurrentSystemMessage, type Message, type SimpleStreamOptions, type SystemMessage } from "@earendil-works/pi-ai";
import { type AgentSession, convertToLlm, SessionManager } from "@earendil-works/pi-coding-agent";
import type { Core } from "../core.ts";
import type { Brain } from "../model.ts";
import type { Turn } from "../turn.ts";
import { visibilityRevision } from "../knowledge/withdrawal.ts";
import { visibleHistory } from "../knowledge/visibility.ts";
import { viewText } from "../view.ts";
import { Calibration, inputOf, limitsOf, type Limits, RECENT_MAX, sizeOf, SUMMARY_MAX, verdictOf } from "./budget.ts";
import { Compactor, memoOf, promptOf } from "./compaction.ts";
import { type Fitted, guarded, refusedText } from "./guard.ts";
import { type Generation, Generations, intact } from "./generations.ts";
import { apply, isLetter, type Item, itemsOf, mailsOf, sizeOfSaid, tighten, type Trim, whole } from "./projection.ts";
import { guest, pastOf, visible } from "./scope.ts";
import { countText, headOf, recentLines } from "./tokens.ts";

export interface ContextStatus {
  state: "idle" | "preparing" | "rebuilding";
  since?: number;
  generation: number;
  /** 发之前估的、服务商回的。没有就是还没量到，不写零。 */
  predicted?: number; actual?: number; limit?: number;
}
interface Step { predicted: number; estimated: number; actual?: number; limits: Limits; tools: number }

/** 眼前情况里哪一行写得太长，就截哪一行，别的行照旧。行首的编号都在，查得回去。 */
const VIEW_MAX = 12_000;
export function fitView(text: string): string {
  for (const max of [Infinity, 1_000, 400, 150, 60]) {
    const short = text.split("\n").map(line => { const cut = max === Infinity ? line : headOf(line, max); return cut === line ? line : `${cut}…（太长没放全，用 look_history 找）`; }).join("\n");
    if (countText(short) <= VIEW_MAX) return short;
  }
  return `${headOf(text, VIEW_MAX - 40)}\n【程序】后面还有，没放全，用 look_history 找`;
}

/** 能腾出这么多才值得问一次模型。 */
const WORTH = 6_000;
/** 从库里摘的前情，太长就从最近的往前留。 */
const history = (core: Core, turn?: Turn) => recentLines(pastOf(core, turn), SUMMARY_MAX - 200);

/**
 * 主脑每次看到什么由这里定。原对话一直留在会话文件里，这里只决定从哪一条看起、前面用什么代替。
 * 只有主循环在一回合开始和结束时换代，后台不碰。
 */
export class BrainContext {
  private readonly dir: string;
  private readonly generations: Generations;
  private readonly calibration = new Calibration();
  private active: Generation | undefined;
  /** 这一回合正在用的，办完了才变成下一代。 */
  private now: Trim = whole();
  private session?: AgentSession;
  private brain?: Brain;
  private last?: Step;
  private rebuiltAt?: number;
  private noted = false;
  private front = { own: "", guest: "" };
  /** 这一回合是外人的，看的是另一份，办完就扔。 */
  private apart = false;
  private revision = 0;
  private readonly compactor: Compactor;

  constructor(private readonly core: Core, private readonly turnOf: () => Turn | undefined) {
    this.dir = join(core.options.dir, "sessions");
    this.generations = new Generations(this.dir);
    this.compactor = new Compactor((event, detail) => this.note(event, detail), () => core.clock.now());
  }

  /** 只记次数、大小、耗时和原因码，不记任何正文。 */
  private note(event: string, detail: Record<string, unknown>): void {
    if (!this.core.dead) this.core.journal.add("context", { status: event, text: JSON.stringify(detail) });
  }

  /** 忘了东西、撤了授权、停了事，整理稿里可能还写着，就不能再用。 */
  private stamp(strict = false): string {
    const { memory, gate, store } = this.core;
    // 还没用上的那份更严：等点的卡撤了、作废了也算变。
    const undone = strict ? store.get("select count(*) n, max(id) last from grants where state in ('void','cancelled')") : undefined;
    return Bun.hash(JSON.stringify([undone, visibilityRevision(store), memory.gone(), gate.grants().map(row => [row.id, row.state]), store.all("select id from todos where state='stopped' order by id").map(row => row.id)])).toString(36);
  }

  /** 接着哪份会话。指针说了算；指着的不见了、坏了，就从库里重来，不去翻别的会话文件。 */
  open(): SessionManager {
    const cwd = this.core.options.dir, { known } = this.generations, found = this.generations.read();
    let manager: SessionManager | undefined;
    if (found) {
      const path = join(this.dir, found.file);
      if (existsSync(path) && intact(path, found.session)) {
        try { manager = SessionManager.open(path, this.dir, cwd); } catch { /* 读不懂就当没有 */ }
        if (manager) this.active = found;
      }
    } else if (!known && existsSync(this.dir) && readdirSync(this.dir).some(file => file.endsWith(".jsonl"))) {
      manager = SessionManager.continueRecent(cwd, this.dir); // 老版本留下的，接过来立指针
    }
    if (!manager) {
      manager = SessionManager.create(cwd, this.dir);
      // 主人刚说的那句会作为来信单独送到，这里不重复。
      const turn = this.turnOf(), before = history(this.core, guest(turn) ? undefined : turn);
      if (before) manager.appendCustomMessageEntry("recap", before, false, { revision: visibilityRevision(this.core.store) });
    }
    if (this.active?.session !== manager.getSessionId()) {
      this.active = this.put({ session: manager.getSessionId(), file: basename(manager.getSessionFile()!), trim: whole(), stamp: this.stamp() }, found?.gen ?? 0);
    }
    this.now = this.active!.trim;
    return manager;
  }

  /** 存不下来也照常干活，只是重启后要从上一代接。 */
  private put(next: Omit<Generation, "gen">, before = this.active?.gen ?? 0, alone = false): Generation {
    try {
      const made = this.generations.commit(before, next, alone);
      if (made) return made;
    } catch { /* 磁盘满、没权限 */ }
    console.warn("[core] 主脑上下文没存成，先用内存里的");
    return { ...next, gen: before + 1 };
  }

  /** front 是主人回合和外人回合各用哪份系统说明。 */
  attach(session: AgentSession, brain: Brain, front: { own: string; guest: string }): void {
    this.session = session;
    this.front = front;
    this.brain = brain;
    const { agent } = session;
    agent.streamFunction = guarded(agent.streamFunction, (given, options, tighter) => this.fit(given, options, tighter));
  }

  /** 一回合开始，还没给模型看任何东西。 */
  begin(): void {
    this.rebuiltAt = undefined;
    this.revision = visibilityRevision(this.core.store);
    this.noted = false;
    if (!this.active) return;
    const turn = this.turnOf();
    if (this.active.stamp !== this.stamp() && (this.active.trim.memo || this.lostRecap())) {
      this.active = this.put({ ...this.active, trim: { ...this.active.trim, memo: history(this.core, guest(turn) ? undefined : turn) }, stamp: this.stamp() }, this.active.gen, true);
    }
    this.adopt();
    // 外人的回合：整理稿和前情里有主人的话、别人的私聊，换成只跟他有关的。只在这一回合用，不存。
    const { trim } = this.active;
    this.apart = !!guest(turn);
    this.now = this.apart ? { ...trim, memo: history(this.core, turn) } : trim;
  }

  /** 主人有话要主脑想，后台的让开。 */
  ownerSpoke(): void { this.compactor.cancel("owner"); }

  /** 新会话开头那份前情提到了刚忘掉的事，整条不看了，得另摘一份干净的。 */
  private lostRecap(): boolean {
    const [first] = this.session ? itemsOf(this.session.sessionManager.buildSessionProjection()) : [];
    return !!first && !this.active?.trim.cut && !isLetter(first) && this.ownItems()[0]?.id !== first.id;
  }

  /** 主人看得到的、现在这一代的全部原文。忘掉的不在里面，整理也就整理不进去。 */
  private ownItems(): Item[] { return visible(this.core, itemsOf(this.session!.sessionManager.buildSessionProjection()), this.active?.trim.cut, undefined); }

  /** 后台做好的那份，照的还是现在这一代、现在这些条目，才换上。后来新加的原文接在后面，一句不少。 */
  private adopt(): void {
    const { core, session, active } = this, made = this.compactor.take();
    if (!made || !session || !active) return;
    const { snapshot, body } = made, items = this.ownItems(), end = items.findIndex(item => item.id === snapshot.cut);
    const same = snapshot.session === active.session && snapshot.gen === active.gen && snapshot.brain === core.options.brain && snapshot.stamp === this.stamp(true)
      && end > 0 && JSON.stringify(items.slice(0, end).map(item => item.id)) === JSON.stringify(snapshot.retired);
    if (!same) { this.note("drop", { why: "stale", gen: snapshot.gen }); return; }
    const memo = memoOf(core, body), saved = items.slice(0, end).reduce((sum, item) => sum + sizeOfSaid(item.message), 0);
    if (countText(memo) > SUMMARY_MAX || countText(memo) >= saved) { this.note("drop", { why: "no-gain", gen: snapshot.gen }); return; }
    this.active = this.put({ ...active, trim: { cut: snapshot.cut, memo, gone: snapshot.gone, clips: snapshot.clips }, stamp: this.stamp() });
    this.note("adopt", { gen: this.active.gen, memo: countText(memo), saved });
  }

  /** 快满了，趁空闲在后台先整理。主人有话等着就不开始，到顶了还有本机重建兜底。 */
  private prepare(): void {
    const { core, session, brain, active, last } = this;
    if (!session || !brain || !active || !last || last.predicted < last.limits.S || brain !== core.options.brain || brain.quotaPaused?.()) return;
    if (core.store.get("select 1 from inbox where who='owner' and state='new'")) return;
    const items = this.ownItems(), turnFrom = items.findLastIndex(isLetter);
    if (turnFrom <= 0) return;
    const next = tighten(items, active.trim, { turnFrom, hard: RECENT_MAX, soft: RECENT_MAX }, () => "");
    const end = items.findIndex(item => item.id === next.cut), retired = items.slice(0, end);
    // 占地方的不是旧对话，整理了也没用。
    if (end <= 0 || retired.reduce((sum, item) => sum + sizeOfSaid(item.message), 0) < WORTH) return;
    this.compactor.start({ session: active.session, gen: active.gen, stamp: this.stamp(true), brain, cut: next.cut!, retired: retired.map(item => item.id), gone: next.gone, clips: next.clips,
      forgotten: core.memory.gone(), prompt: promptOf(core, retired, active.trim.memo, Math.min(24_000, Math.floor(last.limits.H * 0.4))) });
  }

  /** 一回合办完、话也存好了。中途收紧过的，从这里起算新的一代。 */
  end(): void {
    this.rebuiltAt = undefined;
    if (this.active && this.apart) this.now = this.active.trim;
    else if (this.active && this.now !== this.active.trim) this.active = this.put({ ...this.active, trim: this.now, stamp: this.stamp() });
    this.prepare();
  }

  status(): ContextStatus {
    const { last } = this, { since } = this.compactor;
    return { state: this.rebuiltAt ? "rebuilding" : since ? "preparing" : "idle", since: this.rebuiltAt ?? since, generation: this.active?.gen ?? 0, predicted: last?.predicted, actual: last?.actual, limit: last?.limits.H };
  }

  /** 换工具、换习惯会重开会话，原对话没变，做好的整理稿还能用。 */
  close(): void { this.compactor.cancel("closed"); this.session = undefined; }
  /** 会话目录整个不要了。 */
  reset(): void { this.close(); this.compactor.reset(); this.active = undefined; this.now = whole(); this.last = undefined; }

  /** 拼出这一步要发的，量过放得下才返回。扩展给的只用系统提示和工具，消息一律从会话里重取。 */
  private fit(given: readonly Message[], options: SimpleStreamOptions | undefined, tighter: boolean): Fitted {
    const { core } = this, turn = this.turnOf(), session = this.session!, model = session.model!, key = `${model.provider}/${model.id}`;
    const limits = limitsOf(model, options?.maxTokens);
    if (!limits) throw new Error(refusedText("这个模型的窗口太小，或者没写清能装多少"));
    // 服务商刚说过装不下，说明估少了，往小里压。
    const H = tighter ? Math.floor(limits.H * 0.6) : limits.H;
    const revision = visibilityRevision(core.store);
    if (this.revision !== revision) {
      this.revision = revision;
      this.now = { ...this.now, memo: history(core, turn) };
    }
    const head = this.headFor(getCurrentSystemMessage([...given]), turn);
    const unavailable = turn?.mails.some(m => !visibleHistory(core, "inbox", m.id));
    const view = turn ? [{ role: "custom" as const, customType: "view", content: unavailable ? "原件已不可用，本轮不要采取行动。" : fitView(viewText(core, turn)), display: false, timestamp: Date.now() }] : [];
    const items = visible(core, itemsOf(session.sessionManager.buildSessionProjection()), this.now.cut, turn);
    const make = (trim: Trim) => {
      const shown = apply(items, trim), messages: Message[] = [...(head ? [head] : []), ...convertToLlm([...shown.map(item => item.message), ...view])];
      const size = sizeOf(messages), estimated = size.total;
      return { shown, messages, size, estimated, predicted: estimated + this.calibration.margin(key, estimated) };
    };
    let made = make(this.now);
    for (let i = 0; i < 2 && verdictOf(made.predicted, { ...limits, H }) === "shrink"; i++) {
      this.rebuiltAt ??= core.clock.now();
      const fixed = make({ gone: [], clips: {}, cut: this.now.cut }).size, others = fixed.system + fixed.tools + sizeOf(convertToLlm(view)).messages;
      const margin = Math.max(made.predicted - made.estimated, this.calibration.margin(key, H)) * (i + 1);
      this.now = tighten(items, this.now, { turnFrom: this.turnFrom(items, turn), hard: H - 1 - margin - others, soft: Math.floor(H / 2) - margin - others }, () => history(core, turn));
      made = make(this.now);
    }
    if (this.rebuiltAt && !this.noted) { this.noted = true; this.note("rebuild", { predicted: made.predicted, limit: H, tools: made.size.tools, system: made.size.system }); }
    if (made.predicted >= H) throw new Error(refusedText(`最少也要约 ${made.predicted}，上限 ${H}`));
    const step: Step = { predicted: made.predicted, estimated: made.estimated, limits, tools: made.size.tools };
    return {
      messages: made.messages,
      sent: () => {
        this.last = step;
        // 模型真收到的才算看过，估算和重拼的不算。
        const seen = new Set(made.shown.flatMap(mailsOf));
        if (turn && !core.dead) core.inbox.read(turn.mails.map(mail => mail.id).filter(id => seen.has(id)));
      },
      answered: message => { step.actual = inputOf(message.usage); this.calibration.note(key, step.estimated, step.actual); },
    };
  }

  /** 外人的回合换一份说明，不重开会话。找不到原来那份就不发，不能带着主人的记忆页出去。 */
  private headFor(head: SystemMessage | undefined, turn: Turn | undefined): SystemMessage | undefined {
    const { own, guest: other } = this.front;
    if (!head) return;
    const external = !!guest(turn);
    const gone = this.core.memory.gone().filter(s => s.trim());
    if ((!external || own === other) && !gone.length) return head;
    let found = false;
    const swap = (text: string) => {
      if (external && text.includes(own)) { found = true; text = text.split(own).join(other); }
      return gone.length ? text.split("\n").filter(line => !gone.some(s => line.includes(s))).join("\n") : text;
    };
    const content = typeof head.content === "string" ? swap(head.content) : head.content.map(part => ({ ...part, text: swap(part.text) }));
    const sections = head.sections && Object.fromEntries(Object.entries(head.sections).map(([name, text]) => [name, text === null ? text : swap(text)]));
    if (external && own !== other && !found) throw new Error("系统说明对不上，这一回合先不发");
    return { ...head, content, ...(sections ? { sections } : {}) };
  }

  private turnFrom(items: Item[], turn: Turn | undefined): number {
    const first = turn?.mails[0]?.id;
    const at = first === undefined ? -1 : items.findLastIndex(item => mailsOf(item).includes(first));
    return at >= 0 ? at : Math.max(0, items.findLastIndex(isLetter));
  }
}
