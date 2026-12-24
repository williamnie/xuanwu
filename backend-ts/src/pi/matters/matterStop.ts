import type { EventBus } from "../../events/bus.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiAction } from "../../db/repositories/pi.ts";
import { getActionProposal, rejectActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { rejectAction } from "../../http/pi/piActionDecision.ts";
import { openActions } from "../actions/actionReturns.ts";
import { matterConversationId } from "./matterSessionStore.ts";
import { appendMatterEvent, mergedFamily, readMatterView, resolveMatterId, setMatterStatus } from "./matterStore.ts";

/** 挂在这件事上、还没了结的任务：叫停之前要先单独取消。 */
export function openLinkedIssues(db: RunnerDatabase, matterId: number): number[] {
  return db.sqlite.query<{ id: number }, [number]>(`
    select i.id from matter_links l join issues i on cast(i.id as text) = l.entity_id
    where l.matter_id = ? and l.entity_type = 'issue' and i.status not in ('done','cancelled')
  `).all(resolveMatterId(db, matterId)).map((row) => row.id);
}

export function stopMatter(db: RunnerDatabase, input: {
  bus?: EventBus; matterId: number; turnId: string; quote: string; conversationId?: string; actionId?: string; now: Date;
}) {
  const result = db.transaction(() => {
    const id = resolveMatterId(db, input.matterId);
    const family = mergedFamily(db, id);
    const matter = readMatterView(db, id)!;
    const conversations = family.map(matterConversationId);
    const pending = new Set(conversations.flatMap(conversation => openActions(db, conversation)));
    // 同一场对话也可能有别的待批动作。只撤主人这次明确指向的那一张。
    if (input.actionId) {
      const action = getPiAction(db, input.actionId);
      if (!action || (!conversations.includes(action.conversation_id) && (!input.conversationId || action.conversation_id !== input.conversationId))) {
        throw new Error("related action must belong to this owner conversation");
      }
      pending.add(action.id);
    }
    const issues = openLinkedIssues(db, id);
    if (issues.length) throw new Error("Cancel linked issues first with issue_status_update: " + issues.join(", "));
    // 主人亲口叫停的，授权记成主人拒绝；其余收尾（待决事件、问他的卡、正在跑的回合）由 setMatterStatus 一起做。
    const rejected: string[] = [];
    for (const actionId of pending) {
      const action = getPiAction(db, actionId);
      if (!action || !["pending", "snoozed"].includes(action.status)) continue;
      rejectAction({ database: db }, action.id, "user:chat", "owner_stopped");
      db.sqlite.run("update app_push_cards set pending=0 where id=?", [`action:${action.id}`]);
      rejected.push(action.id);
    }
    setMatterStatus(db, id, "dropped", input.now);
    appendMatterEvent(db, { matterId: id, kind: "owner_stopped", dedupeKey: `owner_stopped:${id}:${input.turnId}`,
      payload: { quote: input.quote, source_ref: `chat_turn:${input.turnId}` }, now: input.now });
    for (const link of matter.links) {
      if (link.entity_type === "pi_action_proposal" && getActionProposal(db, link.entity_id)?.status === "proposed") {
        rejectActionProposal(db, link.entity_id, "user:chat", "owner_stopped");
      }
    }
    for (const member of family) {
      db.sqlite.run("update app_push_cards set pending=0 where pending=1 and id glob ?", [`contact:app:matter:delivered:${member}:*`]);
    }
    return { ok: true, matter_id: id, status: "dropped", rejected_actions: rejected };
  }).immediate();
  input.bus?.publish({ type: "matter.updated", payload: JSON.stringify({ matter_id: result.matter_id, kind: "owner_stopped" }) });
  input.bus?.publish({ type: "app.feed_changed" });
  return result;
}
