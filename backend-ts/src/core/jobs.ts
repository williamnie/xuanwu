import { keepJob } from "./recovery/guards.ts";
import { progressText } from "./words.ts";
import type { Core } from "./core.ts";
import type { Row } from "./db.ts";
import type { Receipt } from "./journal.ts";
import type { JobState, Log, Worker } from "./package.ts";
import { Busy, Refused } from "./turn.ts";
import type { ChangeBinding, ChangeObservation } from "./packages/delivery/changeTypes.ts";

/** 派出去的活。只拿到交代单，干完像一封新信一样回来；带回来的话不算主人说的。 */
export class Jobs {
  private readonly running = new Map<number, ReturnType<Worker["start"]>>();
  constructor(private readonly core: Core, readonly workers: Map<string, Worker>) {}

  reserve(name: string, task: string, from: { todo?: number; byOwner: boolean; turn?: number; requestTurn?: number; priorJob?: string }): number {
    const { store, clock, requester } = this.core;
    return store.tx(() => {
      const id = store.insert("jobs", { kind: name, task, todo: from.todo, by_owner: from.byOwner ? 1 : 0, started_at: clock.now() });
      requester.bindJob(id, from);
      return id;
    });
  }

  start(name: string, task: string, from: { todo?: number; byOwner: boolean; turn?: number; requestTurn?: number; priorJob?: string; checkOf?: string }, args: Record<string, unknown> = {}): number {
    if (name === "code" && this.core.changes) throw new Refused("改代码需要经过验收流程和本次开工单");
    if (!this.workers.has(name)) throw new Refused(`没有 ${name} 这种活`);
    const { store, clock } = this.core;
    const id = this.reserve(name, task, from);
    // 无待办的补验也要接得上。重启后回执会重建，关联不能只放在回调里。
    if (from.checkOf && name === "code_look") this.core.journal.add("mark", { text: `chat-look:J${id}`, status: from.checkOf });
    try { this.launchReserved(id, { task, args, turn: from.turn }); } catch (error) {
      if (error instanceof Busy) store.run("delete from jobs where id=?", id); // 还会再试，不留一串没派成的
      else store.run("update jobs set state='failed', result=?, ended_at=? where id=?", error instanceof Error ? error.message : String(error), clock.now(), id);
      throw error;
    }
    return id;
  }

  launchReserved(id: number, options: {
    task: string; args: Record<string, unknown>; turn?: number; change?: ChangeBinding;
    observe?(fact: ChangeObservation): void; finish?(ok: boolean, result: string, failure?: JobState["failure"]): void;
  }): void {
    const row = this.row(id), worker = row && this.workers.get(row.kind);
    if (!worker) throw new Refused("这次派活没有可用执行器");
    if (row.state !== "running" || this.running.has(id)) throw new Refused("这次派活已用过");
    const { turn, finish, ...given } = options, wires = this.wires(id, turn);
    const active = worker.start({ ...wires, ...given, ...(finish ? { finish } : {}) });
    if (this.live(id)) this.running.set(id, active);
  }

  /** 重启前派出去、由别处管着的活，接着干。接不上就返回 false，原样留着。 */
  resumeReserved(id: number, options: { change: ChangeBinding; observe(fact: ChangeObservation): void; finish(ok: boolean, result: string, failure?: JobState["failure"]): void }): boolean {
    const row = this.row(id);
    if (row.state !== "running" || this.running.has(id)) return false;
    const again = this.workers.get(row.kind)?.resume?.({ ...this.wires(id), task: row.task, ...options });
    if (again) this.running.set(id, again);
    return !!again;
  }

  active(id: number): boolean { return this.running.has(id); }
  forget(id: number): void { this.running.delete(id); }

  /** 活跟程序之间的几根线。 */
  private wires(id: number, turn?: number) {
    const log = this.core.journal.log({ turn, job: `J${id}` });
    return {
      id: `J${id}`, log: ((kind, status, detail) => { if (!this.core.dead) log(kind, status, detail); }) as Log,
      progress: (text: string) => { if (this.live(id)) { this.core.store.run("update jobs set progress=? where id=?", text, id); this.core.changed(); } },
      note: (text: string) => { if (this.live(id)) { this.letter(this.row(id), `还没做完：${text}`); this.core.changed(); this.core.loop.kick(); } },
      finish: (ok: boolean, result: string, failure?: JobState["failure"]) => { if (this.live(id)) this.end(id, ok ? "done" : "failed", result, failure); },
    };
  }

  /** 一个动作没做完，转成活接着做，返回给 agent 看的回执。子 agent 自己等它做完，不另外变成活。 */
  carryOn(receipt: Receipt, from: { todo?: number; byOwner: boolean; turn?: number; job?: string; signal?: AbortSignal }): Receipt | Promise<Receipt> {
    const { going, ...rest } = receipt;
    if (!going) return receipt;
    if (going.kind === "code" && this.core.changes) throw new Refused("改代码需要经过验收流程和本次开工单");
    if (from.job) return this.stay(going, from.job, from.signal);
    const id = this.start(going.kind, going.task, from, going.args);
    return { ...rest, ok: true, silent: true, text: `${receipt.text}\n转到后台接着跑，编号 J${id}，做完另外来信。要停就 stop J${id}` };
  }
  private async stay(going: NonNullable<Receipt["going"]>, job: string, signal?: AbortSignal): Promise<Receipt> {
    const { progress, log } = this.wires(Number(job.slice(1)));
    return await new Promise<Receipt>((yes, no) => {
      const running = this.workers.get(going.kind)!.start({ id: `${job}-${crypto.randomUUID().slice(0, 8)}`, task: going.task, args: going.args, log, progress, note: progress, finish: (ok, text) => yes({ ok, text }) });
      const stop = () => void running.stop().then(left => yes({ ok: false, text: `被叫停了，可能做了一半${left ? `；还剩 ${left}` : ""}` }), no);
      if (signal?.aborted) stop(); else signal?.addEventListener("abort", stop, { once: true });
    });
  }

  /** 叫停。照实说还剩几个进程。 */
  async stop(id: number): Promise<string> { return (await this.stopResult(id)).text; }

  async stopResult(id: number): Promise<{ confirmed: boolean; text: string }> {
    if (this.core.delivery?.owns(id)) return await this.core.delivery.stopJob(id);
    if (this.core.changes?.owns(id)) return await this.core.changes.stopJob(id);
    if (this.core.effects?.ownsJob(id)) return await this.core.effects.stopJob(id);
    return await this.stopRegistered(id);
  }

  async stopRegistered(id: number): Promise<{ confirmed: boolean; text: string }> {
    const row = this.row(id);
    if (!row) throw new Refused(`没有 J${id}`);
    const { t } = this.core;
    // 上次没确认停下的还留着，再停一次照样去问，不能说它本来就没在跑。
    if (row.state !== "running" && !this.running.has(id)) return { confirmed: true, text: t("J{0} 本来就没在跑", id) };
    if (row.state === "running") this.core.store.run("update jobs set state='stopped', ended_at=? where id=?", this.core.clock.now(), id);
    let left: number | string;
    try { left = await this.running.get(id)?.stop() ?? t("没收到执行器的回话"); }
    catch { left = t("执行器没有回话，可能还在跑"); }
    if (left === 0) this.running.delete(id);
    if (left === 0) return { confirmed: true, text: t("J{0} 停了{1}", id, row.progress ? t("，停在：{0}", progressText(t, row.progress)) : "") };
    const why = typeof left === "string" ? left : t("还剩 {0} 个进程没退出", left);
    const text = t("J{0} 未确认停下：{1}", id, why.replace(/[\r\n]+/g, " ").slice(0, 150));
    if (!this.core.dead) this.core.store.run("update jobs set progress=? where id=?", text, id);
    return { confirmed: false, text };
  }

  /** 关机：重启后接得上的放着，别的都断掉。 */
  close(): void { for (const [id, job] of this.running) if (this.workers.get(this.row(id).kind)?.resume) job.pause?.(); else void job.stop().catch(() => undefined); this.running.clear(); }

  /** 开机时：接得上的接着干；接不上的写信告诉它，不悄悄没了。 */
  recover(): void {
    for (const row of this.core.store.all("select * from jobs where state='running'")) {
      if (this.core.delivery?.owns(row.id)) continue;
      if (this.core.changes?.owns(row.id)) continue;
      if (this.core.effects?.ownsJob(row.id) || keepJob(this.core.store, row.id, row.todo)) continue;
      const again = this.workers.get(row.kind)?.resume?.({ ...this.wires(row.id), task: row.task });
      if (again) this.running.set(row.id, again); else this.end(row.id, "failed", "机器重启，活断了，没有做完");
    }
  }
  state(id: number): JobState | undefined { const row = this.row(id) as Row | undefined; return row && { ref: `J${id}`, state: row.state, ok: row.state === "done", progress: row.progress, result: row.result }; }
  row(id: number): Row { return this.core.store.get("select * from jobs where id=?", id)!; }
  private live(id: number): boolean { return !this.core.dead && this.row(id).state === "running"; }

  private letter(row: Row, text: string, more = ""): void {
    const checkOf = row.kind === "code_look" && row.state !== "running" && this.core.store.get(
      "select status from journal where kind='mark' and text=?", `chat-look:J${row.id}`)?.status;
    const key = row.state === "running" ? "job-note:" + crypto.randomUUID() : checkOf ? `chat-look:${checkOf}:J${row.id}` : undefined;
    this.core.inbox.put({ who: "result", key, name: `活 J${row.id}`, channel: row.kind, body: `${row.task}\n${text}`, todo: row.todo ?? undefined, followsUp: !!row.by_owner, note: `活带回来的内容，不是主人说的话${more}` });
  }

  private end(id: number, state: "done" | "failed", result: string, failure?: JobState["failure"]): void {
    const { store, clock } = this.core;
    this.running.delete(id);
    const mailed = store.tx(() => {
      store.run("update jobs set state=?, result=?, ended_at=? where id=?", state, result, clock.now(), id);
      const job = { ...this.state(id)!, failure };
      const replies = this.core.each(pack => pack.ended?.(job));
      if (replies.some(reply => typeof reply !== "string" && reply.deferred)) {
        store.run("update jobs set state='deferred' where id=?", id);
        return false;
      }
      if (state === "done") this.core.requester.accept(id);
      const more = replies.map(text => `。${text}`).join("");
      this.letter(this.row(id), `${state === "done" ? "做完了" : "没做成"}：${result}`, more);
      return true;
    });
    this.core.changed();
    if (mailed) this.core.loop.kick();
  }
}
