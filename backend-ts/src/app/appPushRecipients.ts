import type { RunnerDatabase } from "../db/database.ts";

const active = new WeakSet<RunnerDatabase>();

export function setAppPushActive(db: RunnerDatabase, enabled: boolean): void {
  if (enabled) active.add(db);
  else active.delete(db);
}

/** Configuration and a registered device are enough; transient FCM failures must remain retryable. */
export function hasAppPushRecipient(db: RunnerDatabase): boolean {
  return active.has(db) && Boolean(db.sqlite.query("select 1 from app_devices where scope='app' and revoked_at='' and push_token<>'' limit 1").get());
}
