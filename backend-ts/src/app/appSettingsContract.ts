/** app.v1 的「我」设置部分（ADR-0099 2.7 修订 2026-11-11），由 appContract.ts 汇总导出。 */
import { Type, type Static } from "@sinclair/typebox";
const text = Type.String({ minLength: 1 });
const isoTime = Type.String({ format: "date-time" });

/** 「我」里的设置（ADR-0099 2.7 修订 2026-11-11）：玄武主动回合的频率、以后都允许的命令程序（可收回）。 */
const proactiveFields = {
  enabled: Type.Boolean(),
  wait_minutes: Type.Integer({ minimum: 10, maximum: 1440 }),
  event_daily_limit: Type.Union([Type.Integer({ minimum: 0, maximum: 100 }), Type.Null()]),
  event_min_gap_minutes: Type.Union([Type.Integer({ minimum: 0, maximum: 720 }), Type.Null()]),
  midday_enabled: Type.Boolean(),
  midday_at: Type.String({ pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" })
};
/** 会话完成提醒（ADR-0099 2.11 修订 2026-11-16）：立即 / 桌面上 2 分钟没人接再提醒（默认）/ 不推送。 */
const sessionNotify = Type.Union([Type.Literal("immediate"), Type.Literal("unseen"), Type.Literal("off")]);
/** 助理的名字（2026-11-28）：默认「玄武」，1–12 个字。 */
const assistantName = Type.String({ minLength: 1, maxLength: 12 });
export const AppSettingsSchema = Type.Object({
  assistant_name: Type.Optional(assistantName),
  proactive: Type.Object(proactiveFields, { additionalProperties: false }),
  session_notify: sessionNotify,
  host_shell_allowed: Type.Array(Type.Object({ program: text, granted_at: isoTime }, { additionalProperties: false }))
}, { $id: "app.settings.v1", additionalProperties: false });
export const AppProactiveUpdateSchema = Type.Partial(Type.Object(proactiveFields), { $id: "app.proactive_update.v1", additionalProperties: false });
export const AppSessionNotifyUpdateSchema = Type.Object({ session_notify: sessionNotify }, { $id: "app.session_notify_update.v1", additionalProperties: false });
export const AppHostShellRevokeSchema = Type.Object({ program: text }, { $id: "app.host_shell_revoke.v1", additionalProperties: false });
export const AppAssistantNameUpdateSchema = Type.Object({ assistant_name: assistantName }, { $id: "app.assistant_name_update.v1", additionalProperties: false });
export type AppSettings = Static<typeof AppSettingsSchema>;

