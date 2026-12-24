/**
 * 事情结掉（办完或作废）时一起收尾的东西（ADR-XW-0104 §8）。由 setMatterStatus 调用，不管从哪条路结的都一样：
 * 还没处理的待决事件了结，还没点的授权撤回，问主人的卡收起。留着任何一样，都会把已经结了的事再叫醒。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiAction, updatePiAction } from "../../db/repositories/pi/actions.ts";
import { recordPiActionAuditEvent } from "../actions/actionAudit.ts";
import { claimActionReturn, openActions } from "../actions/actionReturns.ts";
import { matterConversationId } from "./matterSessionStore.ts";

const CLOSED_BY = "system:matter_closed";

/** heldUpTo：有回合还在跑、不打断它时，它看过的事件（编号到这里为止）留给它自己收尾，它据此判断哪些话主人已经答过。 */
export function settleClosedMatter(db: RunnerDatabase, family: number[], now: Date, heldUpTo = 0): void {
  db.sqlite.run(`update matter_events set decision_outcome = 'decided', decided_at = ?
    where matter_id in (select value from json_each(?)) and needs_decision = 1 and decision_outcome = 'pending' and id > ?`, [now.toISOString(), JSON.stringify(family), heldUpTo]);
  for (const member of family) {
    for (const actionId of openActions(db, matterConversationId(member))) withdrawAction(db, actionId, now);
    db.sqlite.run("update app_push_cards set pending = 0 where pending = 1 and id glob ?", [`contact:app:matter:ask:${member}:*`]);
  }
}

/** 主人已经批了、正在执行的不动：命令停不下来，结果照常记一笔。 */
function withdrawAction(db: RunnerDatabase, actionId: string, now: Date): void {
  const action = getPiAction(db, actionId);
  if (!action || !["pending", "snoozed"].includes(action.status)) return;
  const rejected = updatePiAction(db, action.id, {
    decided_by: CLOSED_BY, status: "rejected",
    result_json: JSON.stringify({ action_id: action.id, action_type: action.action_type, reason: "matter_closed", status: "rejected" })
  });
  recordPiActionAuditEvent(db, rejected, "approval_withdrawn", { actor: CLOSED_BY, decision: "reject", reason: "the matter was closed before this was decided" });
  claimActionReturn(db, rejected, now);
  db.sqlite.run("update app_push_cards set pending = 0 where id = ?", [`action:${action.id}`]);
}
