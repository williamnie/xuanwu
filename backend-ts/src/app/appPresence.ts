import type { RunnerDatabase } from "../db/database.ts";
import { deviceToken, hashDeviceToken } from "../http/app/deviceTokens.ts";
const listeners = new WeakMap<RunnerDatabase, Set<() => void>>();
export const APP_OFFLINE_GRACE_MS = 60_000;
export function subscribeAppPresence(db: RunnerDatabase, listener: () => void): () => void {
  const set = listeners.get(db) ?? new Set<() => void>();
  listeners.set(db, set); set.add(listener);
  return () => { set.delete(listener); };
}
export function markAppPresence(db: RunnerDatabase, request: Request, online: boolean, now = Date.now()) {
  const token = deviceToken(request);
  if (!token) return;
  const hash = hashDeviceToken(token);
  const before = db.sqlite.query<{ online_until: number }, [string]>("select online_until from app_devices where token_hash=? and revoked_at='' and scope='app'").get(hash);
  if (!before) return;
  // 距离在线租约过期还有 60 秒以上时无需重复写库，避免高频只读请求反复抢占 SQLite 写锁。
  if (online && before.online_until > now + 60_000) return;
  db.sqlite.run(`update app_devices set offline_since=case
    when ? then 0 when online_until>0 then min(online_until,?) else offline_since end,
    online_until=? where token_hash=? and revoked_at='' and scope='app'`, [online ? 1 : 0, now, online ? now + 90_000 : 0, hash]);
  if ((before.online_until > now) !== online) for (const listener of listeners.get(db) ?? []) listener();
}
/** Expired leases imply their offline timestamp; checking grace never writes. */
export function appOfflineGraceUntil(db: RunnerDatabase, now = Date.now()): number {
  const row = db.sqlite.query<{ since: number | null }, [number]>(`select max(case
    when online_until>0 and online_until<=? then online_until else offline_since end) as since
    from app_devices where scope='app' and revoked_at=''`).get(now);
  return row?.since ? row.since + APP_OFFLINE_GRACE_MS : 0;
}
export function appIsOnline(db: RunnerDatabase, now = Date.now()): boolean {
  return !!db.sqlite.query("select 1 from app_devices where revoked_at='' and online_until>? limit 1").get(now);
}
