import type { RunnerDatabase } from "../../db/database.ts";
import { createPiNotificationIntent } from "../../db/repositories/pi/notificationIntents.ts";
import { bt } from "../../i18n/text.ts";

/** Durable slot ownership is committed with the feed record, independently of FCM receipt. */
export function appBriefForSlot(db: RunnerDatabase, slot: string): number | null {
  const row = db.sqlite.query<{ brief_id: number }, [string]>(`
    select b.id as brief_id from pi_notification_intents i
    join pi_briefs b on b.id=json_extract(i.payload_json,'$.brief_id')
    where i.kind='app_brief' and i.idempotency_key=? and b.delivery_status='app_delivered'
  `).get(slot);
  return row?.brief_id ?? null;
}

export function recordAppBriefDelivery(db: RunnerDatabase, id: number, slot: string, now: Date): void {
  createPiNotificationIntent(db, {
    kind: "app_brief", target_channel: "app", state: "sent", decision: "send",
    idempotency_key: slot || `brief:${id}`, sent_at: now.toISOString(),
    summary: bt("b.pi.briefs.appBriefDelivery.1"),
    payload_json: { brief_id: id, brief_slot: slot }
  });
}
