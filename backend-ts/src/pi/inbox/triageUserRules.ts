import type { RunnerDatabase } from "../../db/database.ts";
import type { InboxChatRecord } from "../../db/repositories/inbox/inboxChats.ts";
import { listPiMemoryItems } from "../../db/repositories/pi/memoryItems.ts";
import { memoryExpired } from "../memory/memoryRetrieval.ts";
import { neutralize, type BlockParts, type TriageContextMessage } from "./triageContext.ts";
import { bt } from "../../i18n/text.ts";
/** Scope filtering precedes the limit, independently of keyword-ranked general memory. */
export function userRuleParts(db: RunnerDatabase, chat: InboxChatRecord, segment: TriageContextMessage[], now: Date): BlockParts {
  const recent = db.sqlite.query<{ sender_key: string; project_id: string }, [number]>(`select sender_key,project_id
    from external_events where inbox_chat_id=? and event_type='message' order by id desc limit 100`).all(chat.id);
  const people = new Set([...segment, ...recent].filter(item => item.sender_key).map(item => `${chat.source}:${item.sender_key}`));
  const projects = new Set(db.sqlite.query<{ project_id: string }, [number]>(`select distinct project_id from inbox_decisions
    where inbox_chat_id=? and status='active' and project_id<>'' order by created_at desc limit 10`).all(chat.id).map(row => row.project_id));
  for (const item of recent) if (item.project_id) projects.add(item.project_id);
  if (chat.project_id) projects.add(chat.project_id);
  const rules = listPiMemoryItems(db, { authority: "user_explicit", disabled: 0 }).filter(item =>
    item.kind === "workflow" && !memoryExpired(item, now.toISOString()) && (
      item.scope === "global" || item.scope === "inbox_chat" && item.scope_id === String(chat.id) ||
      item.scope === "person" && people.has(item.scope_id) || item.scope === "project" && projects.has(item.scope_id)
    )).sort((a, b) => Number(b.scope !== "global") - Number(a.scope !== "global") || b.updated_at.localeCompare(a.updated_at)).slice(0, 20);
  return { heading: bt("b.pi.inbox.triageUserRules.1"),
    lines: rules.map(item => `- [${neutralize(item.scope + ":" + item.scope_id)}] ${neutralize(item.content)}`), empty: bt("b.pi.inbox.triageUserRules.2") };
}
