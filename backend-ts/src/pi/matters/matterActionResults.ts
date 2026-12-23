/** ADR-XW-0104：事项会话里提交、等主人批准的动作有了结果，写成这件事的待决事件，由会话接着办。 */
import type { RunnerDatabase } from "../../db/database.ts";
import { actionOutcome, claimActionReturn, unreturnedActions } from "../actions/actionReturns.ts";
import { matterIdOfConversation } from "./matterSessionStore.ts";
import { appendMatterEvent, getMatter, resolveMatterId } from "./matterStore.ts";

export const MATTER_ACTION_RESULT_EVENT = "action_result";

/** 返回有新结果的事项。事情已经办完或作废的只留记录，不再叫醒。 */
export function raiseMatterActionResults(db: RunnerDatabase, now = new Date()): number[] {
  const raised = new Set<number>();
  for (const action of unreturnedActions(db, { now })) {
    const origin = matterIdOfConversation(action.conversation_id);
    if (origin === null || !getMatter(db, origin)) continue;
    db.sqlite.transaction(() => {
      if (!claimActionReturn(db, action, now)) return;
      const matter = getMatter(db, resolveMatterId(db, origin))!;
      const open = matter.status !== "done" && matter.status !== "dropped";
      appendMatterEvent(db, {
        matterId: matter.id, kind: MATTER_ACTION_RESULT_EVENT, dedupeKey: `${MATTER_ACTION_RESULT_EVENT}:${action.id}`, needsDecision: open, now,
        payload: { action_id: action.id, action_type: action.action_type, outcome: actionOutcome(action) }
      });
      if (open) raised.add(matter.id);
    })();
  }
  return [...raised];
}
