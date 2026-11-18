import type { RunnerDatabase } from "../db/database.ts";
import { brainModelConfigured, createBrainModel } from "../pi/brain/brainModel.ts";
import { runSkillDiscovery, skillDiscoveryDue } from "../skills/business/skillDiscovery.ts";

const CHECK_INTERVAL_MS = 30 * 60_000;

/** ADR-XW-0101：每 30 分钟看一次，距上次总结满设置的天数（默认 2 天）就总结一次候选技能。 */
export function startSkillDiscoveryRuntime(db: RunnerDatabase) {
  const abort = new AbortController();
  let running: Promise<unknown> | null = null;
  const timer = setInterval(() => {
    if (running || abort.signal.aborted || !skillDiscoveryDue(db) || !brainModelConfigured(db, "skill_discovery")) return;
    running = runSkillDiscovery(db, createBrainModel(db, "skill_discovery"), new Date(), AbortSignal.any([abort.signal, AbortSignal.timeout(300_000)]))
      .catch((error) => console.warn("[skills] discovery failed:", error instanceof Error ? error.message : error))
      .finally(() => { running = null; });
  }, CHECK_INTERVAL_MS);
  return async () => {
    clearInterval(timer);
    abort.abort();
    await running;
  };
}
