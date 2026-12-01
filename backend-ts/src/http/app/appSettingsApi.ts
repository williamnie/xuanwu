/**
 * 手机「我」里的设置（ADR-0099 2.7 修订，2026-11-11 用户要求）：
 *
 * | GET  | /api/app/settings                    | 主动回合设置 + 以后都允许的命令程序 |
 * | POST | /api/app/settings/proactive          | 部分更新主动回合设置（与网页同一份 pi.contact.settings.proactive） |
 * | POST | /api/app/settings/host-shell/revoke  | 收回「以后都允许」的某个程序 |
 * | POST | /api/app/settings/assistant-name     | 助理改名（2026-11-28），1–12 个字 |
 * | POST | /api/app/settings/session-notify     | 会话完成提醒：immediate / unseen / off（ADR-0099 2.11 修订 2026-11-16） |
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { checkAppContract } from "../../app/appContract.ts";
import type { AppSettings } from "../../app/appSettingsContract.ts";
import { assistantName, normalizeAssistantName, saveAssistantName } from "../../app/assistantName.ts";
import { saveSessionNotifyMode, sessionNotifyMode, type SessionNotifyMode } from "../../app/sessionNotifyMode.ts";
import type { EventBus } from "../../events/bus.ts";
import { ContactSettingsError, readContactSettings, writeContactSettings } from "../../pi/contact/contactSettings.ts";
import { listHostShellAllowedPrograms, revokeHostShellProgram } from "../../pi/tools/hostShellAllow.ts";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";
import { requireAutonomyUser } from "../pi/piAutonomyApi.ts";
import { bt } from "../../i18n/text.ts";

export function appSettingsView(db: RunnerDatabase): AppSettings {
  return {
    assistant_name: assistantName(db),
    proactive: readContactSettings(db).proactive,
    session_notify: sessionNotifyMode(db),
    host_shell_allowed: listHostShellAllowedPrograms(db).map(item => ({ program: item.program, granted_at: item.granted_at }))
  };
}

export function registerAppSettingsRoutes(router: Router, db: RunnerDatabase, bus?: Pick<EventBus, "publish">): void {
  router.get("/api/app/settings", () => json(appSettingsView(db)));
  router.post("/api/app/settings/proactive", async request => {
    requireAutonomyUser(request);
    const body = await request.json().catch(() => null);
    const errors = checkAppContract("app.proactive_update.v1", body);
    if (errors.length) throw new HttpError(400, bt("b.http.app.appSettingsApi.1", { value: errors[0] }));
    try { writeContactSettings(db, { proactive: body }); }
    catch (error) {
      if (error instanceof ContactSettingsError) throw new HttpError(400, error.message);
      throw error;
    }
    return json(appSettingsView(db));
  });
  router.post("/api/app/settings/session-notify", async request => {
    requireAutonomyUser(request);
    const body = await request.json().catch(() => null);
    if (checkAppContract("app.session_notify_update.v1", body).length) throw new HttpError(400, bt("b.http.app.appSettingsApi.2"));
    saveSessionNotifyMode(db, (body as { session_notify: SessionNotifyMode }).session_notify);
    // 出卡等待随档位变化：立即重新投影，「立即」档下已跑完的会话马上出卡。
    bus?.publish({ type: "app.feed_changed" });
    return json(appSettingsView(db));
  });
  router.post("/api/app/settings/assistant-name", async request => {
    requireAutonomyUser(request);
    const body = await request.json().catch(() => null);
    const name = checkAppContract("app.assistant_name_update.v1", body).length
      ? null
      : normalizeAssistantName((body as { assistant_name: string }).assistant_name);
    if (!name) throw new HttpError(400, bt("b.http.app.appSettingsApi.3"));
    saveAssistantName(db, name);
    return json(appSettingsView(db));
  });
  router.post("/api/app/settings/host-shell/revoke", async request => {
    requireAutonomyUser(request);
    const body = await request.json().catch(() => null);
    if (checkAppContract("app.host_shell_revoke.v1", body).length) throw new HttpError(400, bt("b.http.app.appSettingsApi.4"));
    revokeHostShellProgram(db, (body as { program: string }).program);
    return json(appSettingsView(db));
  });
}
