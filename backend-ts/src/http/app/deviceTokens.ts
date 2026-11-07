import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { RunnerDatabase } from "../../db/database.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { requireAutonomyUser } from "../pi/piAutonomyApi.ts";

const PREFIX = "xw_device_";
export const hashDeviceToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function deviceToken(request: Request): string | null {
  const value = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  return value?.startsWith(PREFIX) ? value : null;
}

export function validDeviceToken(db: RunnerDatabase, token: string): boolean {
  return !!scopedDevice(db, token);
}

/** `app` is a paired phone; `agent_report` is a dev-machine hook that may only post session reports (ADR 2.11). */
export type DeviceScope = "app" | "agent_report";
export function scopedDevice(db: RunnerDatabase, token: string): { id: string; scope: DeviceScope } | null {
  return db.sqlite.query<{ id: string; scope: DeviceScope }, [string]>(
    "select id,scope from app_devices where token_hash=? and revoked_at=''"
  ).get(hashDeviceToken(token));
}

export function createDeviceToken(db: RunnerDatabase, name: string, scope: DeviceScope = "app", id: string = randomUUID()) {
  const token = `${PREFIX}${randomBytes(32).toString("base64url")}`;
  const device = { id, name, created_at: new Date().toISOString(), revoked_at: "" };
  db.sqlite.run("insert into app_devices(id,name,token_hash,created_at,scope) values(?,?,?,?,?)",
    [device.id, device.name, hashDeviceToken(token), device.created_at, scope]);
  return { device, token };
}

export function registerDeviceTokenRoutes(router: Router, db: RunnerDatabase): void {
  const noStore = (value: unknown) => json(value, { headers: { "cache-control": "no-store" } });
  router.get("/api/auth/devices", () => noStore({ devices: db.sqlite.query(
    "select id,name,created_at,revoked_at from app_devices order by created_at desc"
  ).all() }));
  router.post("/api/auth/devices", async request => {
    requireAutonomyUser(request);
    const body = await parseJsonBody(request) as Record<string, unknown>;
    if (!body || typeof body.name !== "string" || !body.name.trim() || body.name.length > 80) throw new HttpError(400, "device name is required (max 80)");
    let hub: URL;
    try { hub = new URL(String(body.hub)); } catch { throw new HttpError(400, "invalid hub address"); }
    if (!["https:", "http:"].includes(hub.protocol) || hub.username || hub.password || hub.search || hub.hash || hub.pathname !== "/") {
      throw new HttpError(400, "hub must be an HTTP(S) origin");
    }
    const result = createDeviceToken(db, body.name.trim());
    const query = new URLSearchParams({ hub: hub.origin, token: result.token });
    return noStore({ ...result, pairing_uri: `xuanwu://pair?${query}`, shown_once: true });
  });
  router.delete("/api/auth/devices/:id", request => {
    requireAutonomyUser(request);
    const id = decodeURIComponent(new URL(request.url).pathname.split("/").at(-1)!);
    const result = db.sqlite.run("update app_devices set revoked_at=?,push_token='',online_until=0 where id=? and revoked_at=''", [new Date().toISOString(), id]);
    if (result.changes === 0) throw new HttpError(404, "active device not found");
    return noStore({ ok: true });
  });
}
