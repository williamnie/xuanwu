/**
 * "告诉 Pi"的撤销：按 tell.applied 事件里记下的原状恢复。每条只能撤销一次。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { setInboxPersonTier } from "../../db/repositories/inbox/inboxPeople.ts";
import { deletePiMemoryItem, getPiMemoryItem } from "../../db/repositories/pi.ts";
import { createPiActionEvent, listPiActionEvents } from "../../db/repositories/pi/actions.ts";
import { cleanString } from "../../util/values.ts";
import { reopenChatItems } from "../inbox/replyClose.ts";
import { TELL_EVENT, TellError, type TellChange } from "./tellPi.ts";
import { bt } from "../../i18n/text.ts";

export const TELL_UNDONE_EVENT = "tell.undone";

export function undoTell(db: RunnerDatabase, undoId: unknown, actor: string, now = new Date()): { undone: true } {
  const id = cleanString(undoId);
  if (!/^tell:[0-9a-f-]{36}$/.test(id)) throw new TellError(400, bt("b.pi.tell.tellUndo.1"));
  const applied = listPiActionEvents(db, { actionId: id, eventType: TELL_EVENT })[0];
  if (!applied) throw new TellError(404, bt("b.pi.tell.tellUndo.2"));
  if (listPiActionEvents(db, { actionId: id, eventType: TELL_UNDONE_EVENT }).length) throw new TellError(409, bt("b.pi.tell.tellUndo.3"));
  const change = (JSON.parse(applied.payload_json || "{}") as { change?: TellChange }).change;
  if (!change) throw new TellError(409, bt("b.pi.tell.tellUndo.4"));
  db.transaction(() => {
    if (change.kind === "memory") {
      if (getPiMemoryItem(db, change.memory_id)) deletePiMemoryItem(db, change.memory_id);
    } else if (change.kind === "bind_project") {
      for (const issue of change.issues) {
        db.sqlite.run("update issues set project_id=?, updated_at=? where id=? and status='triage' and project_id=?",
          [issue.before, now.toISOString(), issue.id, change.after]);
      }
    } else if (change.kind === "closed") {
      reopenChatItems(db, change.closed_id, actor, now);
    } else {
      setInboxPersonTier(db, change.source, change.person_key, change.before as never, now);
    }
    createPiActionEvent(db, { action_id: id, actor: cleanString(actor) || "operator", event_type: TELL_UNDONE_EVENT, reason: change.kind, payload_json: "{}" });
  }).immediate();
  return { undone: true };
}
