import { expect, test } from "bun:test";
import { autonomyFixture } from "../pi/piInboxAutonomy.testFixture.ts";
import { checkAppContract } from "../../app/appContract.ts";
import type { AppSettings } from "../../app/appSettingsContract.ts";
import { readContactSettings } from "../../pi/contact/contactSettings.ts";
import { grantHostShellProgram, listHostShellAllowedPrograms } from "../../pi/tools/hostShellAllow.ts";
import { createDeviceToken } from "./deviceTokens.ts";
import { createRequestHandler } from "../server.ts";
import { assistantName, assistantNamePrompt } from "../../app/assistantName.ts";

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
  expect(initial.proactive).toEqual({ enabled: true, wait_minutes: 60, event_daily_limit: null, event_min_gap_minutes: null, midday_enabled: true, midday_at: "12:30" });
  expect(initial.host_shell_allowed.map(item => item.program)).toEqual(["chrome-use"]);

  const updated = await call("/api/app/settings/proactive", { wait_minutes: 90, midday_enabled: false });
  expect(updated.status).toBe(200);
  expect(readContactSettings(f.db).proactive).toMatchObject({ wait_minutes: 90, midday_enabled: false, event_daily_limit: null });
  expect((await call("/api/app/settings/proactive", { wait_minutes: 1 })).status).toBe(400);
  expect((await call("/api/app/settings/proactive", { channel: "telegram" })).status).toBe(400);
  expect(readContactSettings(f.db).channel).toBe("");

  for (const limits of [{ event_daily_limit: 12, event_min_gap_minutes: 30 }, { event_daily_limit: null, event_min_gap_minutes: null }, { event_daily_limit: 0, event_min_gap_minutes: 0 }]) {
    const response = await call("/api/app/settings/proactive", limits);
    expect(response.status).toBe(200);
    const settings = await (await call("/api/app/settings")).json() as AppSettings;
    expect(settings.proactive).toMatchObject(limits);
    expect(checkAppContract("app.settings.v1", settings)).toEqual([]);
  }
  for (const patch of [{ event_daily_limit: -1 }, { event_daily_limit: 101 }, { event_daily_limit: "12" }, { event_min_gap_minutes: 721 }, { event_min_gap_minutes: 0.5 }]) {
    expect((await call("/api/app/settings/proactive", patch)).status).toBe(400);
  }

  const revoked = await (await call("/api/app/settings/host-shell/revoke", { program: "chrome-use" })).json() as AppSettings;
  expect(revoked.host_shell_allowed).toEqual([]);
  expect(listHostShellAllowedPrograms(f.db)).toEqual([]);
  expect((await call("/api/app/settings", undefined, "bad-token")).status).toBe(401);
});

test("助理改名：设置和握手都带名字，改名后进入每回合提示词，非法名字不收", async () => {
  const f = await setup();
  const phone = createDeviceToken(f.db, "phone");
  const handle = createRequestHandler(f.router, "master", { database: f.db });
  const call = (path: string, body?: unknown) => handle(new Request(`http://localhost${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${phone.token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  }));
  expect(((await (await call("/api/app/settings")).json()) as AppSettings).assistant_name).toBe("玄武");
  expect(assistantNamePrompt(f.db)).toBe("");

  const renamed = await call("/api/app/settings/assistant-name", { assistant_name: "  小北 " });
  expect(renamed.status).toBe(200);
  const settings = await renamed.json() as AppSettings;
  expect(settings.assistant_name).toBe("小北");
  expect(checkAppContract("app.settings.v1", settings)).toEqual([]);
  expect(assistantName(f.db)).toBe("小北");
  expect(assistantNamePrompt(f.db)).toContain('"小北"');
  const meta = await (await call("/api/app/meta")).json();
  expect(meta.assistant_name).toBe("小北");
  expect(checkAppContract("app.meta.v1", meta)).toEqual([]);

  for (const bad of ["", "   ", "一二三四五六七八九十一二三", "两\n行", 3]) {
    expect((await call("/api/app/settings/assistant-name", { assistant_name: bad })).status).toBe(400);
  }
  expect(assistantName(f.db)).toBe("小北");
});
