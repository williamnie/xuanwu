/** app.v1 里桌面会话（Claude / Codex / Pi / Antigravity）的只读视图与续聊消息（ADR 2.11），由 appContract.ts 汇总导出。 */
import { Type, type Static } from "@sinclair/typebox";
import { EXTERNAL_AGENTS } from "./sessionContinuationTypes.ts";

const literals = <const T extends readonly string[]>(values: T) => Type.Union(values.map((value) => Type.Literal(value)));
const text = Type.String({ minLength: 1 });
const isoTime = Type.String({ format: "date-time" });

export const AppSessionMessageSchema = Type.Object({
  message_id: text, client_message_id: text,
  status: literals(["sending", "delivered", "running", "completed", "failed", "waiting_approval"] as const),
  reason: Type.Optional(Type.String()), turn_seq: Type.Optional(Type.Integer({ minimum: 1 })),
  text: Type.Optional(Type.String({ maxLength: 4000 })),
  /** 在等你授权时 agent 给的原生选项，由 App 和桌宠的加急卡处理。 */
  approval: Type.Optional(Type.Object({
    id: text, tool: Type.String(), detail: Type.String(),
    options: Type.Array(Type.Object({
      id: text, kind: literals(["allow_once", "allow_session", "allow_always", "deny"] as const), rule: Type.Optional(Type.String())
    }, { additionalProperties: false })),
    expires_at: Type.Optional(isoTime)
  }, { additionalProperties: false })),
  created_at: isoTime, updated_at: isoTime
}, { $id: "app.session_message.v1", additionalProperties: false });
export type AppSessionMessage = Static<typeof AppSessionMessageSchema>;
export const AppSessionSaySchema = Type.Object({
  text: Type.String({ minLength: 1, maxLength: 4000 }),
  client_message_id: Type.String({ minLength: 8, maxLength: 100, pattern: "^[A-Za-z0-9_-]+$" })
}, { $id: "app.session_say.v1", additionalProperties: false });
/** `GET /api/app/agent-sessions/:id`：桌面直接开的会话，只读（ADR 2.11）。 */
export const AppAgentSessionSchema = Type.Object({
  contract: Type.Literal("app.agent_session.v1"),
  id: text,
  subject_key: Type.Optional(Type.String({ pattern: "^session:[0-9a-f]{64}$" })),
  version: Type.Optional(Type.String({ pattern: "^[0-9a-f]{64}$" })),
  agent: literals(EXTERNAL_AGENTS),
  /** 工作目录最后一段。 */
  project: Type.String(),
  branch: Type.String(),
  machine: Type.String(),
  /** 最近的人类 prompt 标题，跳过 agent/工具注入，脱敏并截断。 */
  title: Type.String(),
  /** 会话还开着（没收到 SessionEnd）。 */
  open: Type.Boolean(),
  last_active_at: isoTime,
  /** 回到电脑上继续的命令。 */
  resume_command: text,
  continuation: Type.Optional(Type.Object({
    can_reply: Type.Boolean(), reason: Type.Optional(Type.String()), delivery: Type.Optional(literals(["live", "resume"] as const)), busy: Type.Optional(Type.Boolean()),
    held_by: Type.Optional(literals(["app", "terminal"] as const))
  }, { additionalProperties: false })),
  messages: Type.Optional(Type.Array(AppSessionMessageSchema)),
  turns: Type.Array(Type.Object({
    message_id: Type.Optional(text),
    seq: Type.Integer({ minimum: 1 }),
    user: Type.Optional(Type.String()),
    assistant: Type.Optional(Type.String()),
    at: isoTime
  }, { additionalProperties: false }))
}, { $id: "app.agent_session.v1", additionalProperties: false });
export type AppAgentSession = Static<typeof AppAgentSessionSchema>;

/** `GET /api/app/agent-sessions` 列表项：独立会话页按需拉取，不依赖主信息流。 */
export const AppAgentSessionSummarySchema = Type.Object({
  id: text,
  subject_key: Type.Optional(Type.String({ pattern: "^session:[0-9a-f]{64}$" })),
  agent: literals(EXTERNAL_AGENTS),
  project: Type.String(),
  branch: Type.String(),
  machine: Type.String(),
  title: Type.String(),
  summary: Type.Optional(Type.String()),
  machine_key: Type.Optional(Type.String()),
  project_id: Type.Optional(Type.Integer({ minimum: 1 })),
  open: Type.Boolean(),
  asking: Type.Boolean(),
  busy: Type.Optional(Type.Boolean()),
  last_active_at: isoTime
}, { additionalProperties: false });
export type AppAgentSessionSummary = Static<typeof AppAgentSessionSummarySchema>;

export const AppAgentSessionListSchema = Type.Object({
  contract: Type.Literal("app.agent_session_list.v1"),
  sessions: Type.Array(AppAgentSessionSummarySchema)
}, { $id: "app.agent_session_list.v1", additionalProperties: false });
export type AppAgentSessionList = Static<typeof AppAgentSessionListSchema>;
