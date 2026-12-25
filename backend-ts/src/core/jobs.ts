import type { Core } from "./core.ts";
import type { Row } from "./db.ts";
import type { Worker } from "./package.ts";
import { Refused } from "./turn.ts";

/** 派出去的活。只拿到交代单，干完像一封新信一样回来；带回来的话不算主人说的。 */
export class Jobs {
  private readonly running = new Map<number, ReturnType<Worker["start"]>>();
  constructor(private readonly core: Core, readonly workers: Map<string, Worker>) {}

  start(name: string, task: string, from: { todo?: number; byOwner: boolean; turn?: number }, args: Record<string, unknown> = {}): number {
    const worker = this.workers.get(name);
    if (!worker) throw new Refused(`没有 ${name} 这种活`);
    const { store, clock } = this.core;
    const id = store.insert("jobs", { kind: name, task, todo: from.todo, by_owner: from.byOwner ? 1 : 0, started_at: clock.now() });
    const log = this.core.journal.log({ turn: from.turn, job: `J${id}` });
    try { this.running.set(id, worker.start({
      id: `J${id}`, task, args, log: (kind, status, detail) => { if (!this.core.dead) log(kind, status, detail); },
      progress: text => { if (this.live(id)) { store.run("update jobs set progress=? where id=?", text, id); this.core.changed(); } },
      finish: (ok, result) => { if (this.live(id)) this.end(id, ok ? "done" : "failed", result); },
    })); } catch (error) {
      store.run("update jobs set state='failed', result=?, ended_at=? where id=?", error instanceof Error ? error.message : String(error), clock.now(), id);
      throw error;
    }
    return id;
  }

  /** 叫停。照实说还剩几个进程。 */
  async stop(id: number): Promise<string> {
    const row = this.row(id);
    if (!row) throw new Refused(`没有 J${id}`);
    if (row.state !== "running") return `J${id} 本来就没在跑`;
    this.core.store.run("update jobs set state='stopped', ended_at=? where id=?", this.core.clock.now(), id);
    const left = await this.running.get(id)?.stop() ?? 0;
    this.running.delete(id);
    if (left && !this.core.dead) this.core.store.run("update jobs set progress=? where id=?", `叫停后还剩 ${left} 个进程没退出`, id);
    return `J${id} 停了${row.progress ? `，停在：${row.progress}` : ""}${left ? `；还剩 ${left} 个进程没退出，它们没有密钥，也出不去` : ""}`;
  }

  /** 关机：派出去的都断掉。库里还写着在跑，下次开机会照实说断了。 */
  close(): void { for (const job of this.running.values()) void job.stop(); this.running.clear(); }

  /** 开机时：上次在跑的都断了，写信告诉它，不悄悄没了。 */
  recover(): void { for (const row of this.core.store.all("select id from jobs where state='running'")) this.end(row.id, "failed", "机器重启，活断了，没有做完"); }
  row(id: number): Row { return this.core.store.get("select * from jobs where id=?", id)!; }
  private live(id: number): boolean { return !this.core.dead && this.row(id).state === "running"; }

  private end(id: number, state: "done" | "failed", result: string): void {
    const { store, clock, inbox } = this.core;
    this.running.delete(id);
    store.tx(() => {
      store.run("update jobs set state=?, result=?, ended_at=? where id=?", state, result, clock.now(), id);
      const row = this.row(id);
      inbox.put({ who: "result", name: `活 J${id}`, channel: row.kind, body: `${row.task}\n${state === "done" ? "做完了" : "没做成"}：${result}`, todo: row.todo ?? undefined, followsUp: !!row.by_owner, note: "活带回来的内容，不是主人说的话" });
    });
    this.core.changed();
    this.core.loop.kick();
  }
}
