import type { RunnerDatabase } from "../../db/database.ts";
import { appendMatterEvent, getMatter, setMatterStatus } from "./matterStore.ts";

export function resolveWaitingPerson(db: RunnerDatabase, value: string): string | null {
  const person = value.trim();
  const rows = db.sqlite.query<{ key: string }, [string, string, string]>(`
    select source || ':' || person_key as key from inbox_people
    where source || ':' || person_key = ? or person_key = ? or lower(display_name) = lower(?) limit 2
  `).all(person, person, person);
  return rows.length === 1 ? rows[0]!.key : null;
}

const keywords = (text: string): Set<string> => {
  const tokens = new Set(text.toLowerCase().match(/[a-z][a-z0-9-]{2,}|\d{3,}/g) ?? []);
  for (const chunk of text.match(/\p{Script=Han}+/gu) ?? []) {
    for (let index = 1; index < chunk.length; index++) tokens.add(chunk.slice(index - 1, index + 1));
  }
  return tokens;
};

export function matchWaitingMatter(db: RunnerDatabase, source: string, sender: string, text: string): number | null {
  if (!sender) return null;
  const tokens = keywords(text);
  const candidates = db.sqlite.query<{ id: number; waiting_topic: string }, [string]>(`
    select id, waiting_topic from matters
    where status = 'waiting_others' and merged_into = 0 and waiting_person_key = ? and waiting_topic <> ''
    order by updated_at desc limit 30
  `).all(`${source}:${sender}`).filter((row) => [...keywords(row.waiting_topic)].filter((token) => tokens.has(token)).length >= 3);
  return candidates.length === 1 ? candidates[0]!.id : null;
}

export function isWaitedSender(db: RunnerDatabase, matterId: number, eventId: number): boolean {
  const matter = getMatter(db, matterId);
  if (matter?.status !== "waiting_others" || !matter.waiting_person_key) return false;
  return Boolean(db.sqlite.query(
    "select 1 from external_events where id = ? and is_self = 0 and source || ':' || sender_key = ?"
  ).get(eventId, matter.waiting_person_key));
}

export function recordWaitedReply(
  db: RunnerDatabase, matterId: number, eventId: number, text: string, now?: Date, options?: { needsDecision?: boolean }
): void {
  const result = appendMatterEvent(db, {
    matterId, kind: "waited_reply", dedupeKey: `waited_reply:${matterId}:${eventId}`, needsDecision: options?.needsDecision ?? true,
    payload: { event_id: eventId, text: text.slice(0, 500) }, now
  });
  if (result.inserted) setMatterStatus(db, matterId, "in_progress", now);
}
