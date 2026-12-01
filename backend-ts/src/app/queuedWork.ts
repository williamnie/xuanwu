import type { AppCard } from "./appContract.ts";

export function isQueuedWork(workStatus: unknown, runStatus: unknown): boolean {
  return workStatus === "todo" && runStatus !== "running" && runStatus !== "recovering";
}

/** Count the final cards after review replacement and snooze filtering. */
export function activeWorkCounts(cards: Iterable<AppCard>): { running: number; queued: number } {
  let running = 0;
  let queued = 0;
  for (const card of cards) {
    if (card.kind !== "running") continue;
    if (card.intent === "queued" || card.label === "排队中") queued++;
    else running++;
  }
  return { running, queued };
}
