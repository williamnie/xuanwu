import { expect, test } from "bun:test";
import { autonomyFixture } from "../pi/piInboxAutonomy.testFixture.ts";
import { checkAppContract } from "../../app/appContract.ts";
import type { AppSettings } from "../../app/appSettingsContract.ts";
import { readContactSettings } from "../../pi/contact/contactSettings.ts";
import { grantHostShellProgram, listHostShellAllowedPrograms } from "../../pi/tools/hostShellAllow.ts";
import { createDeviceToken } from "./deviceTokens.ts";
import { createRequestHandler } from "../server.ts";

const setup = autonomyFixture("xuanwu-app-settings-");

test("手机「我」读写主动回合设置、收回以后都允许的程序，均经设备令牌", async () => {
  const f = await setup();
  const phone = createDeviceToken(f.db, "phone");
  const handle = createRequestHandler(f.router, "master", { database: f.db });
  const call = (path: string, body?: unknown, token = phone.token) => handle(new Request(`http://localhost${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  }));
  grantHostShellProgram(f.db, { program: "chrome-use", grantedBy: "user", example: "chrome-use extension install" });

  const initial = await (await call("/api/app/settings")).json() as AppSettings;
  expect(checkAppContract("app.settings.v1", initial)).toEqual([]);
  expect(initial.proactive).toEqual({ enabled: true, wait_minutes: 60, event_daily_limit: 12, event_min_gap_minutes: 30, midday_enabled: true, midday_at: "12:30" });
  expect(initial.host_shell_allowed.map(item => item.program)).toEqual(["chrome-use"]);

  const updated = await call("/api/app/settings/proactive", { wait_minutes: 90, midday_enabled: false });
  expect(updated.status).toBe(200);
  expect(readContactSettings(f.db).proactive).toMatchObject({ wait_minutes: 90, midday_enabled: false, event_daily_limit: 12 });
  expect((await call("/api/app/settings/proactive", { wait_minutes: 1 })).status).toBe(400);
  expect((await call("/api/app/settings/proactive", { channel: "telegram" })).status).toBe(400);
  expect(readContactSettings(f.db).channel).toBe("");

  const revoked = await (await call("/api/app/settings/host-shell/revoke", { program: "chrome-use" })).json() as AppSettings;
  expect(revoked.host_shell_allowed).toEqual([]);
  expect(listHostShellAllowedPrograms(f.db)).toEqual([]);
  expect((await call("/api/app/settings", undefined, "bad-token")).status).toBe(401);
});
