import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Clock, FakeClock } from "../clock.ts";
import { Core, type CoreOptions } from "../core.ts";
import type { Who } from "../inbox.ts";
import { FakeWorld } from "../packages/fakeWorld.ts";
import type { Turn } from "../turn.ts";
import { fauxBrain } from "./faux.ts";

/** 不经过模型，直接摆出一个回合去碰关口。给第 2 关的单元测试用。 */
export async function bench(given: Partial<CoreOptions> | ((clock: Clock) => Partial<CoreOptions>) = {}) {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-bench-"));
  const clock = new FakeClock(new Date("2027-03-08T10:00").getTime());
  let options = typeof given === "function" ? given(clock) : given;
  const world = new FakeWorld({ calendar: [], nights: {} }, clock, join(dir, "world.jsonl"));
  const faux = await fauxBrain();
  faux.brain.online = false; // 单元测试里模型一直连不上，关口和停止照样得好使
  let shown = true;
  const make = () => new Core({ dir, clock, brain: faux.brain, packages: world.packages(), simulated: true, entrance: { show: () => shown, presence: () => "手机在线" }, ...options });
  let core = make();
  const self = {
    get core() { return core; }, clock, world, dir,
    setShown(value: boolean) { shown = value; },
    /** 开始一个回合。上一个没结束的就当办完了。 */
    async turn(from: Who, body: string, more: { name?: string; followsUp?: boolean; todo?: number; saidAt?: number } = {}): Promise<Turn> {
      self.end();
      const name = more.name ?? (from === "owner" ? "主人" : from === "other" ? "张三" : "闹钟");
      const id = core.inbox.put({ who: from, name, sender: from === "other" || from === "ai" ? `fake:${name}` : undefined, channel: from === "owner" ? "手机" : "工作单聊", body, followsUp: more.followsUp, todo: more.todo, saidAt: more.saidAt })!;
      if (from === "owner") { core.record("owner", body, "手机"); core.gate.ownerSpoke(); }
      core.inbox.take([id]);
      core.inbox.read([id]);
      const turn: Turn = { id: core.journal.newTurn(`#${id} ${name}`), from, name, channel: "手机", followsUp: !!more.followsUp, todo: more.todo, mails: core.store.all("select * from inbox where id=?", id) as never, startedAt: clock.now(), did: [], tools: 0 };
      core.loop.current = turn;
      return turn;
    },
    end() {
      if (core.loop.current) core.inbox.done(core.loop.current.mails.map(mail => mail.id));
      core.loop.current = undefined;
    },
    /** 把钟拨快几秒，该做的做完。 */
    async pass(seconds: number) { clock.set(clock.now() + seconds * 1000); core.tick(); await Promise.all(core.gate.inflight); await core.idle(); },
    /** 发出去以前还要再看一眼对方那边，所以可能要等两轮。 */
    async settle() { do { await Promise.all(core.gate.inflight); await Bun.sleep(0); } while (core.gate.inflight.size); },
    state: (id: number) => core.gate.row(id)?.state,
    /** 下次开机时换掉几样。 */
    swap(next: Partial<CoreOptions>) { options = { ...options, ...next }; },
    /** 像断电一样重来，可以隔一段时间才开机。 */
    async reboot(downSeconds = 0) { core.close(); clock.set(clock.now() + downSeconds * 1000); core = make(); core.tick(); await self.settle(); },
    todo(byOwner: boolean, title = "事") { return core.store.insert("todos", { title, want: title, by_owner: byOwner ? 1 : 0, by_name: byOwner ? "主人" : "张三", state: "open", next_kind: "do_now", next_text: "做", created_at: clock.now(), updated_at: clock.now() }); },
    dispose() { core.close(); rmSync(dir, { recursive: true, force: true }); },
  };
  return self;
}
export type Bench = Awaited<ReturnType<typeof bench>>;
