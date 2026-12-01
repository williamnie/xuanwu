import type { RunnerDatabase } from "../db/database.ts";
import { sessionOwner } from "./sessionContinuationTypes.ts";
import { bt } from "../i18n/text.ts";

type HookDevice = { id: string; scope: string; revoked_at: string; replaced_by: string };
const device = (db: RunnerDatabase, id: string) => db.sqlite.query<HookDevice, [string]>(
  "select id,scope,revoked_at,replaced_by from app_devices where id=?"
).get(id);

export const INSTALL_HOOKS_REASON = () => (bt("b.app.sessionHookDevices.1"));
export const EXPIRED_HOOK_REASON = () => (bt("b.app.sessionHookDevices.2"));

/** Read-only, one-hop resolution. A replacement is provenance, never authentication. */
export function resolveSessionHookDevice(db: RunnerDatabase, id: string) {
  const source = device(db, id);
  let resolved = source;
  if (source?.scope === "agent_report" && source.revoked_at && source.replaced_by) {
    const next = device(db, source.replaced_by);
    // No recursion: a revoked successor (even with its own successor) cannot authorize this session.
    if (next?.scope === "agent_report" && !next.revoked_at) resolved = next;
  }
  const owner = resolved?.scope === "agent_report" && !resolved.revoked_at ? sessionOwner(resolved.id) : null;
  return { deviceId: owner ? resolved!.id : id, owner,
    reason: source?.revoked_at ? EXPIRED_HOOK_REASON() : INSTALL_HOOKS_REASON() };
}

/** Called only after hooks.install verifies the exact replacement token on the target machine. */
export function replaceSessionHookDevice(db: RunnerDatabase, oldId: string, newId: string): boolean {
  return db.transaction(() => {
    const previous = device(db, oldId), next = device(db, newId);
    if (!previous || previous.scope !== "agent_report" || previous.revoked_at || previous.replaced_by
      || oldId.startsWith("session-hook:") || oldId === newId) return false;
    if (next?.scope !== "agent_report" || next.revoked_at || !sessionOwner(newId)) throw new Error("invalid hook replacement");
    db.sqlite.run("update app_devices set revoked_at=?,replaced_by=? where id=?", [new Date().toISOString(), newId, oldId]);
    db.sqlite.run("update external_agent_sessions set device_id=? where device_id=?", [newId, oldId]);
    db.sqlite.run("update external_agent_messages set device_id=? where device_id=? and status not in ('completed','failed')", [newId, oldId]);
    return true;
  }).immediate();
}
