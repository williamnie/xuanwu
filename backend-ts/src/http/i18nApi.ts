import type { RunnerDatabase } from "../db/database.ts";
import { APP_LANGUAGES, appLanguage, appLanguageSource, saveAppLanguage } from "../i18n/language.ts";
import { CHAT_LANGUAGE_MODES, chatLanguageMode, saveChatLanguageMode } from "../i18n/chatLanguageMode.ts";
import { readUserTimeZone, UserScheduleError, writeUserSchedule } from "../pi/contact/userSchedule.ts";
import { HttpError, json, parseJsonBody } from "./errors.ts";
import type { Router } from "./router.ts";

export function registerI18nRoutes(router: Router, context: { database: RunnerDatabase }): void {
  router.get("/api/i18n", () => json(languageResponse(context.database)));
  router.put("/api/i18n", async (request) => {
    const body = await parseJsonBody(request);
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    if (input.language === undefined && input.chat_language_mode === undefined && input.time_zone === undefined) {
      throw new HttpError(400, "language, chat_language_mode or time_zone is required");
    }
    try {
      context.database.transaction(() => {
        if (input.language !== undefined) saveAppLanguage(context.database, input.language);
        // TD-7：原 persona.language_mode，对话最终回复是否跟随用户消息语言。
        if (input.chat_language_mode !== undefined) saveChatLanguageMode(context.database, input.chat_language_mode);
        // 用户时区：整个玄武的本地时间口径（分拣、提醒、简报、作息、页面显示），与作息设置共用 pi.user_schedule.timezone。
        if (input.time_zone !== undefined) writeUserSchedule(context.database, { timezone: input.time_zone });
      }).immediate();
    } catch (error) {
      if (error instanceof UserScheduleError) throw new HttpError(400, "time_zone must be an IANA time zone, such as Asia/Shanghai");
      throw new HttpError(400, error instanceof Error ? error.message : "invalid language");
    }
    return json(languageResponse(context.database));
  });
}

function languageResponse(db: RunnerDatabase): Record<string, unknown> {
  const zone = readUserTimeZone(db);
  return {
    time_zone: zone.time_zone,
    time_zone_source: zone.source,
    language: appLanguage(db),
    language_source: appLanguageSource(db),
    supported_languages: APP_LANGUAGES,
    chat_language_mode: chatLanguageMode(db),
    supported_chat_language_modes: CHAT_LANGUAGE_MODES
  };
}
