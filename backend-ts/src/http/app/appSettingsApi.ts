/**
 * 手机「我」里的设置（ADR-0099 2.7 修订，2026-11-11 用户要求）：
 *
 * | GET  | /api/app/settings                    | 主动回合设置 + 以后都允许的命令程序 |
 * | POST | /api/app/settings/proactive          | 部分更新主动回合设置（与网页同一份 pi.contact.settings.proactive） |
 * | POST | /api/app/settings/host-shell/revoke  | 收回「以后都允许」的某个程序 |
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { checkAppContract } from "../../app/appContract.ts";
import type { AppSettings } from "../../app/appSettingsContract.ts";
import { ContactSettingsError, readContactSettings, writeContactSettings } from "../../pi/contact/contactSettings.ts";
import { listHostShellAllowedPrograms, revokeHostShellProgram } from "../../pi/tools/hostShellAllow.ts";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";
import { requireAutonomyUser } from "../pi/piAutonomyApi.ts";

export function appSettingsView(db: RunnerDatabase): AppSettings {
  return {
    proactive: readContactSettings(db).proactive,
    host_shell_allowed: listHostShellAllowedPrograms(db).map(item => ({ program: item.program, granted_at: item.granted_at }))
  };
}

export function registerAppSettingsRoutes(router: Router, db: RunnerDatabase): void {
  router.get("/api/app/settings", () => json(appSettingsView(db)));
  router.post("/api/app/settings/proactive", async request => {
    requireAutonomyUser(request);
    const body = await request.json().catch(() => null);
    const errors = checkAppContract("app.proactive_update.v1", body);
    if (errors.length) throw new HttpError(400, `设置无效：${errors[0]}`);
    try { writeContactSettings(db, { proactive: body }); }
    catch (error) {
      if (error instanceof ContactSettingsError) throw new HttpError(400, error.message);
      throw error;
    }
    return json(appSettingsView(db));
  });
  router.post("/api/app/settings/host-shell/revoke", async request => {
    requireAutonomyUser(request);
    const body = await request.json().catch(() => null);
    if (checkAppContract("app.host_shell_revoke.v1", body).length) throw new HttpError(400, "program 无效");
    revokeHostShellProgram(db, (body as { program: string }).program);
    return json(appSettingsView(db));
  });
}
