import type { AppHideDelivery } from "../../app/appContract.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { HttpError } from "../errors.ts";
import { bt } from "../../i18n/text.ts";

export function hideAppDelivery(db: RunnerDatabase, cardId: string, body: AppHideDelivery, now = new Date()): boolean {
  return db.transaction(() => {
    // card ID 跟随 Work 生命周期；必须同时比对 Handoff 和版本。
    const page = projectAppFeed(db, now, { includeHiddenDeliveries: true }).page;
    const item = page.items.find(i => i.type === "card" && i.id === cardId);
    const args = [cardId, body.handoff_id, body.expected_revision];
    const hidden = db.sqlite.query("select 1 from app_card_state where id=? and hidden_handoff_id=? and hidden_handoff_revision=?").get(...args);
    if (!item || item.type !== "card") {
      if (hidden) return false;
      throw new HttpError(404, bt("b.http.app.hideAppDelivery.1"));
    }
    const card = item.card;
    if (card.hide_delivery_revision !== body.expected_revision || card.kind !== "delivered" || card.subject_ref.type !== "handoff" ||
        card.subject_ref.id !== body.handoff_id || card.updated_at !== body.expected_updated_at) {
      throw new HttpError(409, bt("b.http.app.hideAppDelivery.2"));
    }
    if (hidden) return false;
    db.sqlite.run(`insert into app_card_state(id,hidden_handoff_id,hidden_handoff_revision,updated_at) values(?,?,?,'')
      on conflict(id) do update set hidden_handoff_id=excluded.hidden_handoff_id,hidden_handoff_revision=excluded.hidden_handoff_revision`, args);
    return true;
  }).immediate();
}
