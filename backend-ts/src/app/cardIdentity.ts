import type { RunnerDatabase } from "../db/database.ts";
import { getInboxDecisionByProposal } from "../db/repositories/inbox/inboxDecisions.ts";

export function proposalCardId(db: RunnerDatabase, proposalId: string): string {
  const decision = getInboxDecisionByProposal(db, proposalId);
  return decision ? `inbox:${decision.id}` : `proposal:${proposalId}`;
}

/** A snooze affects both clients; it never changes the underlying authorization. */
export function cardSnoozed(db: RunnerDatabase, id: string, now = new Date()): boolean {
  const state = db.sqlite.query<{ snoozed_until: string }, [string]>("select snoozed_until from app_card_state where id=?").get(id);
  return !!state && state.snoozed_until > now.toISOString();
}
