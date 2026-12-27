import { MINUTE } from "../clock.ts";

/** 一句话的编号。没等到回音又原样再发，用同一个编号，玄武只记一次；发成了、改过或隔久了就是新的一句。 */
export function sendKey(now: () => number = Date.now) {
  let last: { draft: string; key: string; at: number } | undefined;
  return {
    of(draft: string): string {
      if (last?.draft !== draft || now() - last.at > 10 * MINUTE) last = { draft, key: crypto.randomUUID(), at: now() };
      return last.key;
    },
    sent(): void { last = undefined; },
  };
}
