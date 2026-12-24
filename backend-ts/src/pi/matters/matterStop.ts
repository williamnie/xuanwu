import type { EventBus } from "../../events/bus.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiAction } from "../../db/repositories/pi.ts";
import { getActionProposal, rejectActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { rejectAction } from "../../http/pi/piActionDecision.ts";
import { openActions } from "../actions/actionReturns.ts";
import { matterConversationId } from "./matterSessionStore.ts";
import { appendMatterEvent, mergedFamily, readMatterView, resolveMatterId, setMatterStatus } from "./matterStore.ts";

// 只有提交停止决定后才中断运行中的回合，避免事务回滚时把别的工作停掉。
const turns = new WeakMap<RunnerDatabase, Map<number, AbortController>>();

export function activeMatterTurns(db: RunnerDatabase) {
  let active = turns.get(db);
  if (!active) turns.set(db, active = new Map());
  return active;
}

export function stopMatter(db: RunnerDatabase, input: {
  bus?: EventBus; matterId: number; turnId: string; quote: string; conversationId?: string; actionId?: string; now: Date;
}) {
  const { family, result } = db.transaction(() => {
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
    const issues = db.sqlite.query<{ id: number }, [number]>(`
      select i.id from matter_links l join issues i on cast(i.id as text) = l.entity_id
      where l.matter_id = ? and l.entity_type = 'issue' and i.status not in ('done','cancelled')
    `).all(id);
    if (issues.length) throw new Error("Cancel linked issues first with issue_status_update: " + issues.map(i => i.id).join(", "));
    setMatterStatus(db, id, "dropped", input.now);
    appendMatterEvent(db, { matterId: id, kind: "owner_stopped", dedupeKey: `owner_stopped:${id}:${input.turnId}`,
      payload: { quote: input.quote, source_ref: `chat_turn:${input.turnId}` }, now: input.now });
    db.sqlite.run("update matter_events set decision_outcome='decided', decided_at=? where matter_id=? and decision_outcome='pending'",
      [input.now.toISOString(), id]);
    const rejected: string[] = [];
    for (const actionId of pending) {
      const action = getPiAction(db, actionId);
      if (!action || !["pending", "snoozed"].includes(action.status)) continue;
      rejectAction({ database: db }, action.id, "user:chat", "owner_stopped");
      db.sqlite.run("update app_push_cards set pending=0 where id=?", [`action:${action.id}`]);
      rejected.push(action.id);
    }
    for (const link of matter.links) {
      if (link.entity_type === "pi_action_proposal" && getActionProposal(db, link.entity_id)?.status === "proposed") {
        rejectActionProposal(db, link.entity_id, "user:chat", "owner_stopped");
      }
    }
    for (const member of family) {
      db.sqlite.run("update app_push_cards set pending=0 where pending=1 and (id glob ? or id glob ?)",
        [`contact:app:matter:ask:${member}:*`, `contact:app:matter:delivered:${member}:*`]);
    }
    return { family, result: { ok: true, matter_id: id, status: "dropped", rejected_actions: rejected } };
  }).immediate();
  for (const member of family) turns.get(db)?.get(member)?.abort();
  input.bus?.publish({ type: "matter.updated", payload: JSON.stringify({ matter_id: result.matter_id, kind: "owner_stopped" }) });
  input.bus?.publish({ type: "app.feed_changed" });
  return result;
}
