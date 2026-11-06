import type { RunnerDatabase } from "../db/database.ts";
import { deviceToken, hashDeviceToken } from "../http/app/deviceTokens.ts";
export function markAppPresence(db: RunnerDatabase, request: Request, online: boolean, now = Date.now()) {
  const token = deviceToken(request);
  if (token) db.sqlite.run("update app_devices set online_until=? where token_hash=? and revoked_at=''", [online ? now + 90_000 : 0, hashDeviceToken(token)]);
}
export function appIsOnline(db: RunnerDatabase, now = Date.now()): boolean {
  return !!db.sqlite.query("select 1 from app_devices where revoked_at='' and online_until>? limit 1").get(now);
}
