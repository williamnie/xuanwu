import { appPushHealth, testAppPush } from "../../app/appPush.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { markAppPresence } from "../../app/appPresence.ts";
import { checkAppContract } from "../../app/appContract.ts";
import { deviceToken, hashDeviceToken } from "./deviceTokens.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
export function registerAppPushRoutes(router: Router, db: RunnerDatabase, sendTest = testAppPush) {
  router.get("/api/app/push-health", () => json(appPushHealth(db), { headers: { "cache-control": "no-store" } }));
  router.get("/api/system/app-push", () => json(appPushHealth(db), { headers: { "cache-control": "no-store" } }));
  const requireDevice = (request: Request) => {
    const token = deviceToken(request);
    const row = token ? db.sqlite.query<{ id: string }, [string]>("select id from app_devices where token_hash=? and revoked_at='' and scope='app'").get(hashDeviceToken(token)) : null;
    if (!row) throw new HttpError(401, "active device required");
    return row.id;
  };
  router.post("/api/app/push-test", async request => {
    const id = requireDevice(request);
    return json(await sendTest(db, id), { headers: { "cache-control": "no-store" } });
  });
  router.post("/api/app/push-token", async request => {
    const id = requireDevice(request);
    const body = await parseJsonBody(request) as { token: string | null };
    if (checkAppContract("app.push_token.v1", body).length) throw new HttpError(400, "invalid push token");
    db.transaction(() => {
      // One installation belongs to one pairing; old pairings must not retain its token.
      if (body.token) db.sqlite.run("update app_devices set push_token='' where push_token=?", [body.token]);
      db.sqlite.run("update app_devices set push_token=? where id=? and revoked_at=''", [body.token ?? "", id]);
    }).immediate();
    return json({ ok: true });
  });
  router.post("/api/app/presence", async request => {
    requireDevice(request);
    const body = await parseJsonBody(request) as { online: boolean };
    if (checkAppContract("app.presence.v1", body).length) throw new HttpError(400, "invalid presence");
    markAppPresence(db, request, body.online);
    return json({ ok: true });
  });
}
