import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { getCurrentSystemMessage, type Message, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { type AgentSession, convertToLlm, SessionManager } from "@earendil-works/pi-coding-agent";
import type { Core } from "../core.ts";
import type { Brain } from "../model.ts";
import type { Turn } from "../turn.ts";
import { recap, viewText } from "../view.ts";
import { Calibration, inputOf, limitsOf, type Limits, sizeOf, SUMMARY_MAX, verdictOf } from "./budget.ts";
import { type Fitted, guarded, refusedText } from "./guard.ts";
import { type Generation, Generations, intact } from "./generations.ts";
import { apply, isLetter, type Item, itemsOf, mailsOf, tighten, type Trim, whole } from "./projection.ts";
import { countText, headOf, tailOf } from "./tokens.ts";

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

/** 从库里摘的前情，太长就从最近的往前留。 */
const history = (core: Core) => tailOf(recap(core), SUMMARY_MAX - 200);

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

  constructor(private readonly core: Core, private readonly turnOf: () => Turn | undefined) {
    this.dir = join(core.options.dir, "sessions");
    this.generations = new Generations(this.dir);
  }

  /** 忘了东西、撤了授权、停了事，整理稿里可能还写着，就不能再用。 */
  private stamp(): string {
    const { memory, gate, store } = this.core;
    return Bun.hash(JSON.stringify([memory.gone(), gate.grants().map(row => [row.id, row.state]), store.all("select id from todos where state='stopped' order by id").map(row => row.id)])).toString(36);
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
      // 主人刚说的那句还没办，会作为来信单独送到，这里不重复也没关系。
      const before = history(this.core);
      if (before) manager.appendCustomMessageEntry("recap", before, false);
    }
    if (this.active?.session !== manager.getSessionId()) {
      this.active = this.put({ session: manager.getSessionId(), file: basename(manager.getSessionFile()!), trim: whole(), stamp: this.stamp() }, found?.gen ?? 0);
    }
    this.now = this.active!.trim;
    return manager;
  }

  /** 存不下来也照常干活，只是重启后要从上一代接。 */
  private put(next: Omit<Generation, "gen">, before = this.active?.gen ?? 0): Generation {
    try {
      const made = this.generations.commit(before, next);
      if (made) return made;
    } catch { /* 磁盘满、没权限 */ }
    console.warn("[core] 主脑上下文没存成，先用内存里的");
    return { ...next, gen: before + 1 };
  }

  attach(session: AgentSession, brain: Brain): void {
    this.session = session;
    this.brain = brain;
    const { agent } = session;
    agent.streamFunction = guarded(agent.streamFunction, (given, options, tighter) => this.fit(given, options, tighter));
  }

  /** 一回合开始，还没给模型看任何东西。 */
  begin(): void {
    this.rebuiltAt = undefined;
    if (!this.active) return;
    if (this.active.trim.memo && this.active.stamp !== this.stamp()) {
      this.active = this.put({ ...this.active, trim: { ...this.active.trim, memo: history(this.core) }, stamp: this.stamp() });
    }
    this.now = this.active.trim;
  }

  /** 一回合办完、话也存好了。中途收紧过的，从这里起算新的一代。 */
  end(): void {
    this.rebuiltAt = undefined;
    if (this.active && this.now !== this.active.trim) this.active = this.put({ ...this.active, trim: this.now, stamp: this.stamp() });
  }

  status(): ContextStatus {
    const { last } = this;
    return { state: this.rebuiltAt ? "rebuilding" : "idle", since: this.rebuiltAt, generation: this.active?.gen ?? 0, predicted: last?.predicted, actual: last?.actual, limit: last?.limits.H };
  }

  close(): void { this.session = undefined; }
  /** 会话目录整个不要了。 */
  reset(): void { this.close(); this.active = undefined; this.now = whole(); this.last = undefined; }

  /** 拼出这一步要发的，量过放得下才返回。扩展给的只用系统提示和工具，消息一律从会话里重取。 */
  private fit(given: readonly Message[], options: SimpleStreamOptions | undefined, tighter: boolean): Fitted {
    const { core } = this, turn = this.turnOf(), session = this.session!, model = session.model!, key = `${model.provider}/${model.id}`;
    const limits = limitsOf(model, options?.maxTokens);
    if (!limits) throw new Error(refusedText("这个模型的窗口太小，或者没写清能装多少"));
    // 服务商刚说过装不下，说明估少了，往小里压。
    const H = tighter ? Math.floor(limits.H * 0.6) : limits.H;
    const head = getCurrentSystemMessage([...given]);
    const view = turn ? [{ role: "custom" as const, customType: "view", content: fitView(viewText(core, turn)), display: false, timestamp: Date.now() }] : [];
    const items = itemsOf(session.sessionManager.buildSessionProjection());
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
      this.now = tighten(items, this.now, { turnFrom: this.turnFrom(items, turn), hard: H - 1 - margin - others, soft: Math.floor(H / 2) - margin - others }, () => history(core));
      made = make(this.now);
    }
    if (made.predicted >= H) throw new Error(refusedText(`最少也要约 ${made.predicted}，上限 ${H}`));
    const step: Step = { predicted: made.predicted, estimated: made.estimated, limits, tools: made.size.tools };
    return {
      messages: made.messages,
      sent: () => {
        this.last = step;
        // 真的要送出去的才算看过，估算和重拼的不算。
        const seen = new Set(made.shown.flatMap(mailsOf));
        if (turn && !core.dead) core.inbox.read(turn.mails.map(mail => mail.id).filter(id => seen.has(id)));
      },
      answered: message => { step.actual = inputOf(message.usage); this.calibration.note(key, step.estimated, step.actual); },
    };
  }

  private turnFrom(items: Item[], turn: Turn | undefined): number {
    const first = turn?.mails[0]?.id;
    const at = first === undefined ? -1 : items.findLastIndex(item => mailsOf(item).includes(first));
    return at >= 0 ? at : Math.max(0, items.findLastIndex(isLetter));
  }
}
