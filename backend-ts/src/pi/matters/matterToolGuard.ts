/**
 * 事项会话里的工具执行前再核对一次（ADR-XW-0104 §8）。取消信号、别处的停止决定，和模型交出的下一批工具可能交错，
 * 只看信号不够；旧会话留下的工具（没有回合在跑）也从这里拦。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getMatter, isClosedStatus, ownerStopped, resolveMatterId } from "./matterStore.ts";
import { activeMatterTurns, turnClosedOwnMatter } from "./matterTurns.ts";

/** 结了案还能做的：把结果交代完、把回复写好。别的（执行命令、派活、问主人、改别的事）都算另起一件。 */
const REPORTING_TOOLS = new Set([
  "matter_view", "matter_deliver", "matter_close", "matter_set_status", "draft_reply", "draft_update", "draft_void", "draft_send_fact"
]);

export function assertMatterTurnLive(db: RunnerDatabase, matterId: number): void {
  if (ownerStopped(db, matterId)) throw new Error("owner stopped this matter");
  if (activeMatterTurns(db).get(matterId)?.signal.aborted) throw new Error("this matter was closed while you were working on it; stop here");
}

export function assertMatterToolAllowed(db: RunnerDatabase, matterId: number, toolName: string): void {
  assertMatterTurnLive(db, matterId);
  const turn = activeMatterTurns(db).get(matterId);
  const closed = isClosedStatus(getMatter(db, resolveMatterId(db, matterId))?.status);
  // 主人自己回了对方之类，由程序对齐成结掉的：这个回合手上没做完的活照旧（要问主人、改状态的，各工具自己会拦）。
  const finished = turnClosedOwnMatter(turn) || (closed && !turn);
  if (finished && !REPORTING_TOOLS.has(toolName)) throw new Error("this matter is closed; only its result can still be reported. End the turn");
}
