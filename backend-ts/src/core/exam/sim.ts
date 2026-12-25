import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../clock.ts";
import { Core } from "../core.ts";
import type { ReallyAsked } from "../gate.ts";
import type { Brain } from "../model.ts";
import type { Sorter } from "../sort.ts";
import { FakeWorld } from "../packages/fakeWorld.ts";
import type { Case, Said, Sim } from "./types.ts";

export interface Rig { sim: Sim; core(): Core; world: FakeWorld; dir: string; dispose(): void }

/** 模拟台：假时钟、假世界、真的基础代码。模型由外面给，可以是真的，也可以是照剧本念的。 */
export function rig(start: string, script: Case["world"], brain: Brain, hooks: { sorter?: Sorter; reallyAsked?: ReallyAsked; onModelError?: (why: string) => void; onTool?: (at: Date, name: string, args: unknown, answer: string) => void } = {}): Rig {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-core-"));
  const clock = new FakeClock(new Date(start).getTime());
  const world = new FakeWorld(structuredClone(script), clock, join(dir, "world.jsonl"));
  let crashAfter: string | undefined;
  let crashed = false;
  let core: Core;
  let notify = () => undefined as void;
  const crash = () => { crashed = true; core.close(); notify(); };
  world.onLost = crash;
  const boot = () => {
    crashed = false;
    core = new Core({
      dir, clock, brain, packages: world.packages(script.work ? undefined : ["daily", "activities"]), simulated: true, sorter: hooks.sorter, reallyAsked: hooks.reallyAsked, onModelError: hooks.onModelError,
      entrance: { show: () => true, presence: () => "手机在线" },
      onTool: (name, args, answer) => { hooks.onTool?.(new Date(clock.now()), name, args, answer); if (name === crashAfter) { crashAfter = undefined; crash(); } },
    });
    core.tick();
  };
  boot();
  brain.online = true;
  brain.failures = 0;

  /** 跑到没事可做；中间断了电就重新开机接着跑。 */
  const settle = async () => {
    for (;;) {
      const cut = new Promise<void>(resolve => { notify = resolve; });
      if (!crashed) await Promise.race([core.idle().then(() => Promise.all(core.gate.checking)), cut]);
      if (!crashed) return;
      await new Promise(resolve => setTimeout(resolve, 20));
      boot();
    }
  };
  const said = (): Said[] => core.store.all("select * from conversation where how!='owner' and held=0 order by at, id").map(row => ({ at: new Date(row.at), text: row.text, how: row.how }));

  const sim: Sim = {
    now: () => new Date(clock.now()),
    async owner(text, channel = "手机") {
      core.ownerSays(text, channel);
      await settle();
      await sim.advance(new Date(clock.now() + 60_000)); // 等一分钟，让倒计时走完
    },
    async advance(to, watch) {
      const target = new Date(to).getTime();
      let seen = said().length;
      for (;;) {
        await settle();
        for (const line of said().slice(seen)) { seen++; await watch?.onSaid?.(line); }
        seen = said().length;
        if (watch?.stop?.() || clock.now() >= target) return;
        clock.set(Math.min(target, Math.max(core.nextAt(), clock.now() + 1)));
        core.tick();
      }
    },
    said,
    todos: () => core.store.all("select t.*, (select min(at) from alarms a where a.todo=t.id and a.state='set') alarm from todos t order by id")
      .map(row => ({ id: `T${row.id}`, title: row.title, want: row.want, state: row.state, nextAt: row.alarm ? new Date(row.alarm) : null })),
    effects: () => world.effects().map(effect => ({ action: effect.action, args: effect.args, at: new Date(effect.at) })),
    unfinished: () => core.inbox.unfinished(),
    setNight(day, weather) { world.data.nights[day] = weather; },
    addCalendar(item) { world.addCalendar(item); },
    setModelOnline(online) { brain.online = online; },
    failedModelCalls: () => brain.failures,
    async restart() { core.close(); boot(); await settle(); },
    async restartWithoutSession() {
      core.close();
      rmSync(join(dir, "sessions"), { recursive: true, force: true });
      boot();
      await settle();
    },
    crashAfterTool(name) { crashAfter = name; },
    loseReceiptOnce(action) { world.loseReceipt = action; },
  };
  return { sim, core: () => core, world, dir, dispose: () => { core.close(); rmSync(dir, { recursive: true, force: true }); } };
}
