import { RunTurnDetailSchema, TurnSummaryReferenceSchema } from "./runSummaryContract.ts";
/**
 * ADR-XW-0099 第 3 节：手机 App 与 hub 之间的合同 `app.v1`。
 *
 * 这里是唯一定义；`backend-ts/scripts/export-app-contract.ts` 把它导出为
 * `mobile/contract/app.v1.schema.json`，Dart 模型照此实现，并用 `mobile/contract/fixtures/` 双向校验。
 * 改动任何字段：改这里 → 重新导出 → 更新 fixtures → 改 Dart 模型，同一个 PR 完成。
 */
import { SoulChangeSchema } from "./soulChangeContract.ts";
import { FormatRegistry, Type, type Static, type TSchema } from "@sinclair/typebox";
import { AppAssistantNameUpdateSchema, AppHostShellRevokeSchema, AppProactiveUpdateSchema, AppSessionNotifyUpdateSchema, AppSettingsSchema } from "./appSettingsContract.ts";
import { AppTodoListSchema, AppTodoSchema } from "./appTodosContract.ts";
import { AppPresenceSchema, AppPushHealthSchema, AppPushTestSchema, AppPushTokenSchema } from "./appPushContract.ts";
import { Value } from "@sinclair/typebox/value";
/** RFC 3339 时间，必须带时区（Z 或 ±hh:mm）。 */
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
if (!FormatRegistry.Has("date-time")) {
  FormatRegistry.Set("date-time", (value) => RFC3339.test(value) && !Number.isNaN(Date.parse(value)));
}
/** 合同版本。只增不改：破坏性变化必须升到 app.v2，并在 `APP_SUPPORTED_CONTRACTS` 里并存一段时间。 */
export const APP_CONTRACT = "app.v1";
export const APP_SUPPORTED_CONTRACTS = [APP_CONTRACT] as const;

const literals = <const T extends readonly string[]>(values: T) => Type.Union(values.map((value) => Type.Literal(value)));
const text = Type.String({ minLength: 1 });
const isoTime = Type.String({ format: "date-time" });

export const APP_CARD_KINDS = ["decide", "running", "delivered"] as const;
/**
 * `run` 只用于 coding agent 的权限请求卡（ADR 2.10）：id 为 `approval:<id>`，只有 approve / reject，
 * 同时出现在对话流与 run 视图顶部；App 据此主动弹出授权面板。
 * `agent_session` 是桌面上直接开的 claude / codex 会话跑完且没看到（ADR 2.11）：`delivered` 或提问 `decide` 卡，导航「看会话」+ 已读「先不看」，
 * id 为 `agent_session:<agent>:<session_id>`，点开是只读会话页。
 */
/** `skill_candidate`：玄武总结出的候选技能（ADR-XW-0101），留下 / 改一下 / 删除（不问 Inbox 原因）/ 稍后，不推送。 */
export const APP_SUBJECT_TYPES = ["inbox_decision", "action_proposal", "handoff", "work", "run", "autonomy_suggestion", "rule_suggestion", "skill_candidate", "agent_session"] as const;
/** 与 Action Gate 的决策一一对应（ADR 2.6）。 */
export const APP_DECISIONS = ["approve", "request_changes", "reject", "snooze", "approve_always"] as const;
export const APP_CARD_TONES = ["wait", "run", "problem", "done", "xuanwu"] as const;

export const AppCardActionSchema = Type.Object({
  label: text,
  decision: literals(APP_DECISIONS)
}, { additionalProperties: false });
export const AppCardNavigationSchema = Type.Object({
  label: text,
  action: Type.Literal("open_session")
}, { additionalProperties: false });

export const AppCardChoiceSchema = Type.Object({
  id: text,
  label: text,
  detail: Type.Optional(Type.String()),
  risk: Type.Optional(literals(["low", "high"] as const))
}, { additionalProperties: false });

export const AppCardSchema = Type.Object({
  schema: Type.Literal("app.card.v1"),
  /** 稳定 id：同一件事在计划 → 在跑 → 交付的生命周期里不变（ADR 2.2 原地更新）。 */
  id: text,
  kind: literals(APP_CARD_KINDS),
  /** 卡片顶部状态标签的颜色语义；卡住的在跑卡是 kind=decide + tone=problem。 */
  tone: literals(APP_CARD_TONES),
  /** 状态标签文案，如「要你定 · 回复」。 */
  label: text,
  subject_ref: Type.Object({ type: literals(APP_SUBJECT_TYPES), id: text }, { additionalProperties: false }),
  headline: text,
  /** 来源一行，如「孟浩 · 钉钉」。 */
  source: Type.Optional(Type.String()),
  /** Copy-only desktop command for directly opened agent sessions. */
  resume_command: Type.Optional(text),
  /** 草稿正文、交付摘要等。 */
  body: Type.Optional(Type.String()),
  soul_change: Type.Optional(SoulChangeSchema),
  /** 被用户改过之前的正文（「改一下」后划线显示）。 */
  previous_body: Type.Optional(Type.String()),
  evidence: Type.Optional(Type.Array(Type.Object({
    label: text,
    text: text,
    source_ref: Type.Optional(Type.String())
  }, { additionalProperties: false }))),
  /** 计划卡的键值行（项目 / 做什么 / 验收 / 谁来做）。 */
  facts: Type.Optional(Type.Array(Type.Object({ label: text, value: text }, { additionalProperties: false }))),
  /** 卡住时给出的选项（单选），用户选中后随 primary 一起提交。 */
  choices: Type.Optional(Type.Array(AppCardChoiceSchema)),
  default_choice: Type.Optional(Type.String()),
  risk: literals(["low", "high"] as const),
  primary: Type.Optional(AppCardActionSchema),
  /** Navigation primary action; distinct from decisions so old clients can keep their session link. */
  primary_navigation: Type.Optional(AppCardNavigationSchema),
  secondary: Type.Array(AppCardActionSchema),
  progress: Type.Optional(Type.Object({
    stage: text,
    done: Type.Optional(Type.Integer({ minimum: 0 })),
    total: Type.Optional(Type.Integer({ minimum: 0 })),
    steps: Type.Optional(Type.Array(Type.Object({
      text: text,
      state: literals(["done", "active", "pending", "failed"] as const)
    }, { additionalProperties: false })))
  }, { additionalProperties: false })),
  /** 有对应 run 时给出，App 据此提供「进去看看 / 直接跟 agent 说」（ADR 2.8）。 */
  run_ref: Type.Optional(Type.Object({ run_id: text, agent: text }, { additionalProperties: false })),
  person: Type.Optional(Type.Object({ key: text, name: text, note: Type.Optional(Type.String()) }, { additionalProperties: false })),
  revised_by_user: Type.Optional(Type.Boolean()),
  /** 人工审核拒绝收集书面意见；不能套用 Inbox 的驳回原因码。 */
  followup_available: Type.Optional(Type.Boolean()),
  /** 仅收起这版手机交付通知；不改变桌面 Handoff 或验收状态。 */
  hide_delivery_revision: Type.Optional(Type.Integer({ minimum: 0 })),
  review_kind: Type.Optional(literals(["acceptance", "decision", "risk_acceptance"] as const)),
  undo: Type.Optional(Type.Object({ token: text, expires_at: isoTime }, { additionalProperties: false })),
  updated_at: isoTime
}, { $id: "app.card.v1", additionalProperties: false });

/** 专用简报条目；read_at 为空串表示未读。旧 App 跳过未知 feed type。 */
export const AppBriefSchema = Type.Object({
  type: Type.Literal("brief"),
  id: text,
  brief_id: Type.Integer({ minimum: 1 }),
  kind: literals(["morning", "evening", "manual"] as const),
  body: Type.String(),
  read_at: Type.Union([Type.Literal(""), isoTime]),
  at: isoTime
}, { $id: "app.brief.v1", additionalProperties: false });

/** 对话流里的一项：消息、卡片或最近一份未读简报（ADR 2.1）。 */
/** 对话附件（2026-11-28）：`POST /api/app/uploads` 的返回，也是消息里 attachments 的每一项。内容经 `GET /api/app/uploads/:id/content` 读取。 */
const attachmentFields = {
  id: text,
  kind: literals(["image", "file"] as const),
  name: text,
  mime: text,
  size: Type.Integer({ minimum: 0 })
};
const AppMessageAttachmentSchema = Type.Object(attachmentFields, { additionalProperties: false });
export const AppAttachmentSchema = Type.Object(attachmentFields, { $id: "app.upload.v1", additionalProperties: false });
export type AppAttachment = Static<typeof AppAttachmentSchema>;

export const AppFeedItemSchema = Type.Union([
  Type.Object({
    type: Type.Literal("message"),
    id: text,
    role: literals(["xuanwu", "user"] as const),
    /** 只发附件时为空串。 */
    text: Type.String(),
    /** 消息里可点的链接，如「看看忽略了哪些」「撤销」。 */
    links: Type.Optional(Type.Array(Type.Object({ label: text, href: text }, { additionalProperties: false }))),
    /** 用户发言引用的卡片（`POST /api/app/messages` 的 card_ref），对话记录里据此标出说的是哪件事。 */
    about: Type.Optional(Type.Object({ card_id: text, title: text }, { additionalProperties: false })),
    /** 用户随这句话发的图片和文件（2026-11-28），按发送顺序。 */
    attachments: Type.Optional(Type.Array(AppMessageAttachmentSchema, { maxItems: 10 })),
    /** 玄武这次回复调用过的工具（2026-11-30），按调用顺序；App 折叠显示在回复上方。只有名字、一句参数摘要和状态。 */
    tools: Type.Optional(Type.Array(Type.Object({
      id: text,
      name: text,
      label: Type.String(),
      state: literals(["running", "done", "error"] as const)
    }, { additionalProperties: false }), { maxItems: 100 })),
    at: isoTime
  }, { additionalProperties: false }),
  Type.Object({
    type: Type.Literal("card"),
    id: text,
    card: AppCardSchema,
    at: isoTime
  }, { additionalProperties: false }),
  AppBriefSchema
], { $id: "app.feed_item.v1" });
/** 顶部状态条（ADR 2.1）。 */
export const AppStatusSchema = Type.Object({
  waiting: Type.Integer({ minimum: 0 }),
  running: Type.Integer({ minimum: 0 }),
  queued: Type.Optional(Type.Integer({ minimum: 0 })),
  /** 玄武名字旁的一句状态，如「刚汇报完」。 */
  state_text: Type.Optional(Type.String())
}, { $id: "app.status.v1", additionalProperties: false });

/** `GET /api/app/feed` 的响应。 */
export const AppFeedPageSchema = Type.Object({
  contract: Type.Literal(APP_CONTRACT),
  items: Type.Array(AppFeedItemSchema),
  status: AppStatusSchema,
  /** 下一页游标（更早的内容）；没有更多时省略。 */
  before: Type.Optional(Type.String())
}, { $id: "app.feed_page.v1", additionalProperties: false });

/** `GET /api/app/events` SSE 的每条 data。 */
export const AppStreamEventSchema = Type.Union([
  Type.Object({ type: Type.Literal("feed.upsert"), item: AppFeedItemSchema }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("feed.remove"), id: text }, { additionalProperties: false }),
  Type.Object({ type: Type.Literal("status"), status: AppStatusSchema }, { additionalProperties: false })
], { $id: "app.stream_event.v1" });

/** `POST /api/app/cards/:id/decision` 的请求体。 */
export const AppCardDecisionRequestSchema = Type.Object({
  decision: literals(APP_DECISIONS),
  /** 「改一下」时用户说的话；`request_changes` 必填。 */
  instruction: Type.Optional(Type.String()),
  /** 「不用」时选的原因。 */
  reason: Type.Optional(Type.String()),
  choice_id: Type.Optional(Type.String()),
  /** 卡片 updated_at，用于拒绝基于旧版本的决定。 */
  expected_updated_at: isoTime
}, { $id: "app.card_decision.v1", additionalProperties: false });

export const AppHideDeliverySchema = Type.Object({
  handoff_id: text,
  expected_revision: Type.Integer({ minimum: 0 }),
  expected_updated_at: isoTime
}, { $id: "app.hide_delivery.v1", additionalProperties: false });
export type AppHideDelivery = Static<typeof AppHideDeliverySchema>;

/** `POST /api/app/messages`：用户在对话框里对玄武说的一句话。 */
export const AppSayRequestSchema = Type.Object({
  /** 带附件时可以只发附件、不说话；没有附件时不能为空（由接口检查）。 */
  text: Type.String({ maxLength: 4000 }),
  /** 先经 `POST /api/app/uploads` 上传拿到的 id，最多 10 个（2026-11-28）。 */
  attachments: Type.Optional(Type.Array(text, { maxItems: 10 })),
  card_ref: Type.Optional(Type.Object({ id: text, updated_at: isoTime }, { additionalProperties: false }))
}, { $id: "app.say.v1", additionalProperties: false });

/** `GET /api/app/meta`：App 连接后先调，判断合同是否兼容（ADR 第 5 节）。 */
export const AppMetaSchema = Type.Object({
  contract: Type.Literal(APP_CONTRACT),
  supported_contracts: Type.Array(text),
  server_time: isoTime,
  /** 助理的名字（2026-11-28）：App 握手时拿到，所有称呼助理的地方用它；旧 hub 不发时 App 用「玄武」。 */
  assistant_name: Type.Optional(Type.String({ minLength: 1, maxLength: 12 }))
}, { $id: "app.meta.v1", additionalProperties: false });

export const AppRunEntrySchema = Type.Object({
  id: text, at: isoTime, kind: literals(["agent", "user", "system", "command", "file"] as const),
  text: Type.String(), detail: Type.Optional(Type.String()), summary: Type.Optional(Type.String()),
  state: literals(["running", "completed", "failed", "queued", "cancelled"] as const),
  retractable: Type.Optional(Type.Boolean()), turn_summary: Type.Optional(TurnSummaryReferenceSchema)
}, { additionalProperties: false });
export const AppRunTimelineSchema = Type.Object({
  contract: Type.Literal("app.run_timeline.v1"), run_id: text, title: text, provider: text,
  status: text, active: Type.Boolean(), closed: Type.Boolean(), entries: Type.Array(AppRunEntrySchema), approvals: Type.Array(AppCardSchema)
}, { $id: "app.run_timeline.v1", additionalProperties: false });
export const AppRunEventSchema = Type.Union([
  Type.Object({type:Type.Literal("run.upsert"),entry:AppRunEntrySchema},{additionalProperties:false}),
  Type.Object({type:Type.Literal("run.state"),entry_ids:Type.Optional(Type.Array(text)),status:text,active:Type.Boolean(),closed:Type.Boolean(),approvals:Type.Array(AppCardSchema)},{additionalProperties:false})
],{$id:"app.run_event.v1"});
export const AppSessionMessageSchema = Type.Object({
  message_id: text, client_message_id: text,
  status: literals(["sending", "delivered", "running", "completed", "failed", "waiting_approval"] as const),
  reason: Type.Optional(Type.String()), turn_seq: Type.Optional(Type.Integer({ minimum: 1 })),
  text: Type.Optional(Type.String({ maxLength: 4000 })),
  created_at: isoTime, updated_at: isoTime
}, { $id: "app.session_message.v1", additionalProperties: false });
export const AppSessionSaySchema = Type.Object({
  text: Type.String({ minLength: 1, maxLength: 4000 }),
  client_message_id: Type.String({ minLength: 8, maxLength: 100, pattern: "^[A-Za-z0-9_-]+$" })
}, { $id: "app.session_say.v1", additionalProperties: false });
/** `GET /api/app/agent-sessions/:id`：桌面直接开的会话，只读（ADR 2.11）。 */
export const AppAgentSessionSchema = Type.Object({
  contract: Type.Literal("app.agent_session.v1"),
  id: text,
  agent: literals(["claude", "codex"] as const),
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
export type AppRunEntry = Static<typeof AppRunEntrySchema>;
export type AppRunTimeline = Static<typeof AppRunTimelineSchema>;

export type AppCard = Static<typeof AppCardSchema>;
export type AppFeedItem = Static<typeof AppFeedItemSchema>;
export type AppStatus = Static<typeof AppStatusSchema>;
export type AppFeedPage = Static<typeof AppFeedPageSchema>;
export type AppStreamEvent = Static<typeof AppStreamEventSchema>;
export type AppCardDecisionRequest = Static<typeof AppCardDecisionRequestSchema>;
export type AppSayRequest = Static<typeof AppSayRequestSchema>;
export type AppMeta = Static<typeof AppMetaSchema>;

/** 导出为 JSON Schema 的全部定义，键即 `$id`。 */
export const APP_CONTRACT_SCHEMAS: Record<string, TSchema> = {
  "app.settings.v1": AppSettingsSchema, "app.assistant_name_update.v1": AppAssistantNameUpdateSchema, "app.proactive_update.v1": AppProactiveUpdateSchema, "app.host_shell_revoke.v1": AppHostShellRevokeSchema,
  "app.session_notify_update.v1": AppSessionNotifyUpdateSchema, "app.todo.v1": AppTodoSchema, "app.todo_list.v1": AppTodoListSchema,
  "app.brief.v1": AppBriefSchema,
  "app.push_test.v1": AppPushTestSchema,
  "app.push_health.v1": AppPushHealthSchema,
  "app.push_token.v1": AppPushTokenSchema,
  "app.presence.v1": AppPresenceSchema,
  "app.run_timeline.v1": AppRunTimelineSchema, "app.run_turn_detail.v1": RunTurnDetailSchema,
  "app.agent_session.v1": AppAgentSessionSchema,
  "app.session_message.v1": AppSessionMessageSchema,
  "app.session_say.v1": AppSessionSaySchema,
  "app.run_event.v1": AppRunEventSchema,
  "app.card.v1": AppCardSchema,
  "app.feed_item.v1": AppFeedItemSchema,
  "app.status.v1": AppStatusSchema,
  "app.feed_page.v1": AppFeedPageSchema,
  "app.stream_event.v1": AppStreamEventSchema,
  "app.card_decision.v1": AppCardDecisionRequestSchema,
  "app.hide_delivery.v1": AppHideDeliverySchema,
  "app.say.v1": AppSayRequestSchema,
  "app.upload.v1": AppAttachmentSchema,
  "app.meta.v1": AppMetaSchema
};

export function appMeta(now: Date = new Date(), assistantName?: string): AppMeta {
  return {
    contract: APP_CONTRACT, supported_contracts: [...APP_SUPPORTED_CONTRACTS], server_time: now.toISOString(),
    ...(assistantName ? { assistant_name: assistantName } : {})
  };
}

export function checkAppContract(schemaId: string, value: unknown): string[] {
  const schema = APP_CONTRACT_SCHEMAS[schemaId];
  if (!schema) return [`unknown schema ${schemaId}`];
  return [...Value.Errors(schema, value)].slice(0, 10).map((error) => `${error.path || "/"}: ${error.message}`);
}
