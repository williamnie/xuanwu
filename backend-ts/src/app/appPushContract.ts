/** app.v1 的推送与在线状态合同，由 appContract.ts 汇总导出。 */
import { Type, type Static } from "@sinclair/typebox";
const literals = <const T extends readonly string[]>(values: T) => Type.Union(values.map((value) => Type.Literal(value)));
const isoTime = Type.String({ format: "date-time" });

export const AppPushTokenSchema = Type.Object({ token: Type.Union([Type.String({minLength: 1, maxLength: 4096, pattern: "^[A-Za-z0-9_:.-]+$"}), Type.Null()]) }, {$id: "app.push_token.v1", additionalProperties: false});
export const AppPushHealthSchema = Type.Object({ status: literals(["not_configured", "pending", "ready", "auth_error", "delivery_error"] as const), last_failure_at: Type.Union([isoTime, Type.Null()]), next_attempt_at: Type.Union([isoTime, Type.Null()]) }, {$id:"app.push_health.v1",additionalProperties:false});
export const AppPresenceSchema = Type.Object({ online: Type.Boolean() }, {$id: "app.presence.v1", additionalProperties: false});
export const AppPushTestSchema = Type.Object({ result: literals(["OK", "NOT_CONFIGURED", "UNREGISTERED", "INVALID_ARGUMENT", "UNAVAILABLE", "AUTH_ERROR", "UNKNOWN"] as const) }, { $id: "app.push_test.v1", additionalProperties: false });
export type AppPushTestResult = Static<typeof AppPushTestSchema>;
