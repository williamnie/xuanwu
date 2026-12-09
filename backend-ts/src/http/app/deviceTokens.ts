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

/** 设备是什么客户端：手机 App 不填；桌宠填 `desktop_pet` 和所在电脑的主机名（同一台电脑不再弹系统横幅）。 */
export const DESKTOP_PET_CLIENT = "desktop_pet";
export type DeviceClient = { client?: string; host?: string };

export function createDeviceToken(db: RunnerDatabase, name: string, scope: DeviceScope = "app", id: string = randomUUID(), client: DeviceClient = {}) {
  const token = `${PREFIX}${randomBytes(32).toString("base64url")}`;
  const device = { id, name, created_at: new Date().toISOString(), revoked_at: "" };
  db.sqlite.run("insert into app_devices(id,name,token_hash,created_at,scope,client,host) values(?,?,?,?,?,?,?)",
    [device.id, device.name, hashDeviceToken(token), device.created_at, scope, client.client ?? "", client.host ?? ""]);
  return { device, token };
}

/** 这台电脑（按主机名）上有没有在线的桌宠。 */
export function desktopPetOnline(db: RunnerDatabase, host: string, now = Date.now()): boolean {
  const name = host.trim().toLowerCase();
  if (!name) return false;
  return !!db.sqlite.query("select 1 from app_devices where client=? and revoked_at='' and online_until>? and lower(host)=? limit 1")
    .get(DESKTOP_PET_CLIENT, now, name);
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
    const client = body.client === DESKTOP_PET_CLIENT ? DESKTOP_PET_CLIENT : "";
    const host = client && typeof body.host === "string" ? body.host.trim().slice(0, 120) : "";
    const result = createDeviceToken(db, body.name.trim(), "app", randomUUID(), { client, host });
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
