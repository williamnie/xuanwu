import type { RunnerDatabase } from "../db/database.ts";
export type FeedCardState = {
  hidden_handoff_id: string | null; hidden_handoff_revision: number | null;
  id: string; snoozed_until: string; previous_body: string | null; revised_by_user: number; updated_at: string;
};
/** Include explicit misses, so missing states do not fall back to one query per card. */
export function readFeedCardStates(db: RunnerDatabase, ids: string[]): Map<string, FeedCardState | null> {
  const keys = [...new Set(ids)], states = new Map<string, FeedCardState | null>(keys.map((id) => [id, null]));
  for (let offset = 0; offset < keys.length; offset += 500) {
    const chunk = keys.slice(offset, offset + 500);
    for (const state of db.sqlite.query<FeedCardState, string[]>(
      `select * from app_card_state where id in (${chunk.map(() => "?").join(",")})`
    ).all(...chunk)) states.set(state.id, state);
  }
  return states;
}
