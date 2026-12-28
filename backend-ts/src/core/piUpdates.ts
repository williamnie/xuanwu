import { PI_AI_VERSION } from "@earendil-works/pi-ai";
import { compareVersions, fetchNpmLatest } from "../integrations/sourcePlugins/cliVersions.ts";
import { DAY, MINUTE } from "./clock.ts";
import type { Core } from "./core.ts";
import type { Package } from "./package.ts";

// 两个包锁在同一版。pi-ai 把版本编进了代码，打包后也不用去找机器上另装的 pi。
const stable = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/;
export function piUpdates(core: Core, latest: (name: string) => Promise<string> = fetchNpmLatest, current: string = PI_AI_VERSION): Package {
  let next = 0, closed = false;
  async function check() {
    // 发布过程中两个 latest 可能短暂不一致，和断网一样等一小时再试。
    let delay = 60 * MINUTE;
    try {
      const [ai, agent] = await Promise.all([latest("@earendil-works/pi-ai"), latest("@earendil-works/pi-coding-agent")]);
      if (closed || core.dead || ai !== agent || !stable.test(ai)) return;
      if (compareVersions(ai, current) > 0) {
        const key = `pi-sdk:${ai}`;
        const added = core.store.tx(() => {
          if (core.store.get("select 1 from journal where kind='mark' and text=?", key)) return false;
          core.record("reminder", core.t("Pi SDK {0} 已发布，玄武还在用 {1}。记得升级，以免错过新模型。", ai, current), "程序");
          core.journal.add("mark", { text: key });
          return true;
        });
        if (added) core.changed();
      }
      delay = DAY;
    } catch {
      if (!closed && !core.dead) console.warn("[core] 没能检查 Pi SDK 版本，一小时后再试。");
    } finally {
      next = core.clock.now() + delay;
    }
  }
  return {
    id: "pi-updates", actions: [],
    tick() {
      if (closed || core.clock.now() < next) return;
      next = Infinity;
      void check();
    },
    close() { closed = true; },
  };
}
