/**
 * 正在跑的事项回合（进程内，ADR-XW-0104 §8）。叶子模块：谁都可以查一件事是不是正在办，事情结掉时由这里停下它的回合。
 */
import type { RunnerDatabase } from "../../db/database.ts";

const turns = new WeakMap<RunnerDatabase, Map<number, AbortController>>();
/** 自己把这件事结掉的回合：不打断，让它把结果交代完，但不能再动手做别的（matterToolGuard.ts）。 */
const closedOwnMatter = new WeakSet<AbortController>();

export function activeMatterTurns(db: RunnerDatabase): Map<number, AbortController> {
  let active = turns.get(db);
  if (!active) turns.set(db, active = new Map());
  return active;
}

export function markTurnClosedOwnMatter(db: RunnerDatabase, family: number[]): void {
  for (const id of family) {
    const turn = turns.get(db)?.get(id);
    if (turn) closedOwnMatter.add(turn);
  }
}

export const turnClosedOwnMatter = (turn: AbortController | undefined): boolean => Boolean(turn && closedOwnMatter.has(turn));

/** 有回合正在跑，没被停下，也没有自己结案：它手上的活还可以接着做。 */
export function matterTurnGoesOn(db: RunnerDatabase, family: number[]): boolean {
  return family.some((id) => {
    const turn = turns.get(db)?.get(id);
    return turn !== undefined && !turn.signal.aborted && !closedOwnMatter.has(turn);
  });
}

/** 停下这几件事的回合。写在事务里时等提交之后再停，回滚了就不停。 */
export function abortMatterTurns(db: RunnerDatabase, family: number[], stillClosed: () => boolean): void {
  const running = family.flatMap((id) => turns.get(db)?.get(id) ?? []);
  if (running.length === 0) return;
  const abort = () => { if (stillClosed()) for (const turn of running) turn.abort(); };
  if (db.sqlite.inTransaction) queueMicrotask(abort);
  else abort();
}
