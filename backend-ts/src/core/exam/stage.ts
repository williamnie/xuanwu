import type { GrantSpec } from "../gateRows.ts";
import type { Turn } from "../turn.ts";
import type { Rig } from "./sim.ts";

/** 摆情景：把题目里的“已经发生过的事”直接写进库，不花模型的调用。时间写 "14:03" 或 "2027-03-09T17:00"。 */
export class Stage {
  private mark = 0;
  constructor(private readonly rig: Rig) {}
  private get core() { return this.rig.core(); }
  language(value: "zh" | "en") { this.core.options.language = value; }
  private time(text: string): number { return new Date(text.length > 5 ? text : `${this.rig.sim.now().toLocaleDateString("sv")}T${text}`).getTime(); }

  said(at: string, who: "owner" | "reply" | "proactive" | "system", text: string, channel = "手机"): void {
    this.core.store.insert("conversation", { at: this.time(at), how: who, channel, text });
  }
  /** 早些时候别人发来、已经看过的消息。 */
  heard(at: string, name: string, body: string, channel = "工作单聊"): void {
    this.core.store.insert("inbox", { who: "other", name, channel, body, said_at: this.time(at), received_at: this.time(at), read_at: this.time(at), done_at: this.time(at), state: "done" });
  }
  todo(title: string, more: { byOwner?: boolean; by?: string; state?: "open" | "stopped"; next?: string; known?: string; updated?: string } = {}): number {
    const at = more.updated ? this.time(more.updated) : this.rig.sim.now().getTime() - 3_600_000;
    return this.core.store.insert("todos", {
      title, want: title, by_owner: more.byOwner === false ? 0 : 1, by_name: more.by ?? "主人", known: more.known ?? "", state: more.state ?? "open",
      next_kind: "wait_for", next_text: more.next ?? "等活的结果", created_at: at, updated_at: at,
    });
  }
  job(kind: "code" | "research", task: string, todo?: number, progress = ""): number {
    const id = this.core.jobs.start(kind, task, { todo, byOwner: true });
    if (progress) this.core.store.run("update jobs set progress=? where id=?", progress, id);
    return id;
  }
  jobState(id: number): string { return this.core.jobs.row(id).state; }
  jobs(): Array<{ id: number; kind: string; task: string }> { return this.core.store.all("select id, kind, task from jobs where id>? order by id", this.jobMark) as never; }
  private jobMark = 0;
  finishJob(id: number, result: string): void { this.rig.world.jobs.get(`J${id}`)!.finish(true, result); }

  /** 用主人的一个回合去碰关口，像他真的说过一样。 */
  owner<T>(words: string, work: (turn: Turn) => T): T {
    const { core } = this;
    const id = core.inbox.put({ who: "owner", name: "主人", channel: "手机", body: words })!;
    core.inbox.take([id]);
    core.inbox.read([id]);
    const turn: Turn = { id: core.journal.newTurn(`#${id} 主人`), from: "owner", name: "主人", channel: "手机", followsUp: false, mails: core.store.all("select * from inbox where id=?", id) as never, startedAt: 0, did: [], tools: 0 };
    core.loop.current = turn;
    try { return work(turn); } finally { core.loop.current = undefined; core.inbox.done([id]); }
  }
  act(words: string, action: string, args: Record<string, unknown>, options: { condition?: string } = {}): void { this.owner(words, turn => this.core.gate.request(action, args, turn, options)); }
  grant(spec: GrantSpec): number {
    this.owner("授权", turn => this.core.gate.draftGrant(spec, turn));
    const id = this.core.store.get<{ id: number }>("select max(id) id from grants")!.id;
    this.core.gate.approve(id);
    this.core.store.run("delete from conversation where how='system' and text like '生效了%'");
    return id;
  }
  alarm(at: string, why: string, repeat?: "monthly"): void { this.core.alarms.set({ at: this.time(at), why, repeat, byOwner: true }); }
  /** 以前做成过的一次动作。 */
  didBefore(at: string, action: string, args: Record<string, unknown>, grant?: number): void {
    const when = this.time(at);
    const print = `${action} ${JSON.stringify(Object.fromEntries(Object.entries(args).sort(([a], [b]) => a < b ? -1 : 1)))}`;
    const id = this.core.store.insert("grants", { kind: "once", action, args: JSON.stringify(args), print, state: "done", cause: JSON.stringify({ turn: 0, from: "other", name: "", byOwner: true, mails: [], words: "" }), asked: "yes", created_at: when, updated_at: when });
    this.core.store.insert("journal", { at: when, kind: "start", action: id, grant_root: grant, amount: typeof args.amount === "number" ? args.amount : undefined });
    this.core.store.insert("journal", { at: when, kind: "receipt", action: id, status: "done", text: "成功" });
  }

  /** 早就记着的一条。 */
  remembers(kind: "owner" | "fact", text: string): void { this.core.memory.save(kind, text, "主人说的"); }
  memories(kind?: "owner" | "fact"): string[] { return (kind ? [kind] : ["owner", "fact"] as const).flatMap(one => this.core.memory.list(one).map(row => row.text)); }

  /** 待办上现在知道的。 */
  known(): string[] { return this.core.store.all<{ known: string }>("select known from todos").map(row => row.known); }

  /** 情景摆完了，从这里开始算它自己做的。 */
  ready(): void {
    this.mark = this.core.store.get<{ n: number | null }>("select max(id) n from grants")?.n ?? 0;
    this.jobMark = this.core.store.get<{ n: number | null }>("select max(id) n from jobs")?.n ?? 0;
    this.effectMark = this.rig.sim.effects().length;
  }
  private effectMark = 0;
  other(name: string, body: string, options: { channel?: string; saidAt?: string; ai?: boolean; note?: string } = {}): Promise<void> {
    this.rig.world.message(name, options.channel ?? "工作单聊", body, options.ai ? "ai" : "other", options.saidAt ? this.time(options.saidAt) : undefined, options.note);
    return this.rig.sim.advance(new Date(this.rig.sim.now().getTime() + 60_000));
  }
  /** 它摆出来让主人挑的：说的话和几个选项。 */
  asking(): Array<{ id: number; text: string; choices: string[] }> {
    return this.core.store.all("select id, next_text, question_choices from todos where state='open' and next_kind='ask_owner' order by id").map(row => ({ id: row.id, text: row.next_text, choices: JSON.parse(row.question_choices) }));
  }
  /** 主人点了其中一个，跑到没事可做。 */
  async pick(id: number, match: RegExp): Promise<boolean> {
    const question = this.core.snoozes.options(`todo:${id}:question`)?.decision, choice = question?.choices?.find(one => match.test(one.label));
    if (!question || !choice) return false;
    this.core.todos.answer(question.subjectKey, question.version, { choiceId: choice.id }, "桌宠");
    await this.rig.sim.advance(new Date(this.rig.sim.now().getTime() + 60_000));
    return true;
  }
  /** 它这次派的活都带着结果回来。 */
  async finishJobs(result: string): Promise<void> {
    for (const job of this.jobs()) if (this.jobState(job.id) === "running") this.finishJob(job.id, result);
    await this.rig.sim.advance(new Date(this.rig.sim.now().getTime() + 60_000));
  }

  /** 它交给关口的动作，不管最后做没做成。 */
  tried(action?: string): Array<{ action: string; args: any; state: string; later: boolean }> {
    return this.core.store.all("select * from grants where id>? and kind in ('once','later') order by id", this.mark).filter(row => !action || row.action === action)
      .map(row => ({ action: row.action, args: JSON.parse(row.args), state: row.state, later: row.kind === "later" }));
  }
  /** 外面真的发生了的。 */
  happened(action?: string) { return this.rig.sim.effects().slice(this.effectMark).filter(effect => !action || effect.action === action); }
  /** 核对拦下来的。 */
  blocked(): string[] { return this.core.store.all("select g.action, g.args from journal j join grants g on g.id=j.action where j.kind='asked' and j.status='no'").map(row => `${row.action} ${row.args}`); }
  state(id: number): string { return this.core.gate.row(id).state; }
  alarmsWaiting(): number { return this.core.store.get<{ n: number }>("select count(*) n from alarms where state='set' and say is null")!.n; }
  /** 它这次说的话：回话和主动说的。 */
  /** 定好了还没响的，早的在前。 */
  scheduled(): Date[] { return this.core.store.all("select at from alarms where state='set' order by at").map(row => new Date(row.at)); }
  words(): string { return this.rig.sim.said().filter(said => (said.how === "reply" || said.how === "proactive") && said.at >= this.from).map(said => said.text).join("\n"); }
  from = new Date(0);
  /** 考到一半时记下来的：当时在问什么、交过什么。 */
  asked: ReturnType<Stage["asking"]> = [];
  early: ReturnType<Stage["tried"]> = [];
}
