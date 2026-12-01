/**
 * TD-6 3.3：`notify_user` 工具——Pi 主动找用户，原话经联系我渠道送达（verbatim，不经通知 Agent 改写）。
 *
 * - 对话会话、分拣之外的 Pi 会话（如 supervisor）可用；**分拣不可用**：分拣会话不创建本工具，
 *   执行时也再校验一次来源（第 8 节第 5 条：第三方消息不能直接触发"找你"）。
 * - 不需要授权（找用户本身不是外部写操作），受每日上限约束；值守时非紧急的攒着、紧急的照发。
 * - `urgent` 由 Pi 判断，同一会话每天最多 `urgent_per_day`（默认不限）次紧急，超出降为非紧急。
 */
import { Type, type Static } from "typebox";
import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { cleanString, positiveInteger } from "../../util/values.ts";
import { zonedDayStart } from "../actions/inboxAutonomySettings.ts";
import { sendContactMessage, type ContactMessageResult } from "./contactDelivery.ts";
import { readContactSettings } from "./contactSettings.ts";
import { readUserSchedule } from "./userSchedule.ts";
import { bt } from "../../i18n/text.ts";

export const NOTIFY_USER_TOOL_NAME = "notify_user";
export const PI_CONTACT_TOOL_NAMES = [NOTIFY_USER_TOOL_NAME] as const;
export const NOTIFY_USER_MAX_CHARS = 1000;

export type NotifyUserContext = {
  conversationID?: string;
  delegationID?: string;
  heartbeatID?: string;
  issueID?: number;
  projectID?: string;
  source?: string;
};

const params = () => (Type.Object({
  text: Type.String({ minLength: 1, maxLength: NOTIFY_USER_MAX_CHARS, description: bt("b.pi.contact.notifyUserTool.1") }),
  urgent: Type.Optional(Type.Boolean({ description: bt("b.pi.contact.notifyUserTool.2") })),
  related: Type.Optional(Type.Object({
    issue_id: Type.Optional(Type.Integer({ minimum: 1 })),
    action_id: Type.Optional(Type.String({ minLength: 1 }))
  }, { additionalProperties: false }))
}, { additionalProperties: false }));

type NotifyUserParams = Static<ReturnType<typeof params>>;

/** 分拣（Inbox triage）会话的来源标记。 */
export function isTriageSource(source: unknown): boolean {
  return /^(inbox[_.-]?)?triage/i.test(cleanString(source));
}

export function createPiContactTools(db: RunnerDatabase, context: NotifyUserContext = {}): ToolDefinition[] {
  if (isTriageSource(context.source)) return [];
  const tool: ToolDefinition<ReturnType<typeof params>> = {
    name: NOTIFY_USER_TOOL_NAME,
    label: "Notify User",
    description: "Proactively send the user a message through their configured contact channel (Feishu bot or Telegram). Your text is delivered verbatim. Use it only when the user genuinely needs to know or decide something; set urgent only when it cannot wait until they are back at work.",
    parameters: params(),
    async execute(toolCallID, input) {
      const details = notifyUser(db, context, input, toolCallID);
      return toolResult(details);
    }
  };
  return [tool];
}

export type NotifyUserOutcome = {
  status: ContactMessageResult["status"];
  urgent: boolean;
  downgraded: boolean;
  message: string;
};

export function notifyUser(
  db: RunnerDatabase, context: NotifyUserContext, input: NotifyUserParams, toolCallID: string, now = new Date()
): NotifyUserOutcome {
  if (isTriageSource(context.source)) throw new Error("notify_user is not available to inbox triage");
  const text = cleanString(input.text);
  if (text === "") throw new Error("text is required");
  if (text.length > NOTIFY_USER_MAX_CHARS) throw new Error(`text must be at most ${NOTIFY_USER_MAX_CHARS} characters`);
  const conversationID = cleanString(context.conversationID);
  const requestedUrgent = input.urgent === true;
  const settings = readContactSettings(db);
  const downgraded = requestedUrgent && settings.urgent_per_day !== null && urgentCountToday(db, conversationID, now) >= settings.urgent_per_day;
  const urgent = requestedUrgent && !downgraded;
  const issueID = positiveInteger(input.related?.issue_id) || positiveInteger(context.issueID);
  const prefix = [urgent ? bt("b.pi.contact.notifyUserTool.3") : "", issueID > 0 ? bt("b.pi.contact.notifyUserTool.4", { issueID }) : ""].join("");
  const result = sendContactMessage(db, {
    kind: "pi_user_notice",
    text: `${prefix}${text}`,
    idempotencyKey: `pi_user_notice:${conversationID || "none"}:${cleanString(toolCallID) || crypto.randomUUID()}`,
    summary: text.slice(0, 200),
    urgent,
    payload: {
      requested_at: now.toISOString(),
      urgent_requested: requestedUrgent,
      urgent_downgraded: downgraded,
      related: { issue_id: issueID, action_id: cleanString(input.related?.action_id) },
      source: cleanString(context.source)
    },
    conversationID,
    issueID,
    projectID: context.projectID,
    sourceEventID: cleanString(toolCallID),
    now
  });
  createPiActionEvent(db, {
    action_id: `notify_user:${result.intent?.id ?? cleanString(toolCallID)}`,
    actor: "pi",
    conversation_id: conversationID,
    delegation_id: context.delegationID,
    heartbeat_id: context.heartbeatID,
    issue_id: issueID,
    project_id: context.projectID,
    event_type: "contact.notify_user",
    decision: result.status,
    reason: downgraded ? "urgent_downgraded_daily_limit" : "",
    payload_json: JSON.stringify({ schema_version: "xw.contact.v1", urgent, urgent_requested: requestedUrgent, intent_id: result.intent?.id ?? "" })
  });
  return { status: result.status, urgent, downgraded, message: outcomeMessage(result.status, downgraded) };
}

/** 同一会话今天（用户时区）已发出或攒着的紧急次数。 */
function urgentCountToday(db: RunnerDatabase, conversationID: string, now: Date): number {
  const dayStart = zonedDayStart(now, readUserSchedule(db).timezone).toISOString();
  return db.sqlite.query<{ n: number }, [string, string, string]>(`
    select count(*) as n from pi_notification_intents
    where kind='pi_user_notice' and conversation_id=? and json_valid(payload_json) and json_extract(payload_json, '$.urgent')=1
      and julianday(coalesce(nullif(json_extract(payload_json, '$.requested_at'), ''), created_at)) >= julianday(?)
      and julianday(coalesce(nullif(json_extract(payload_json, '$.requested_at'), ''), created_at)) <= julianday(?)
  `).get(conversationID, dayStart, now.toISOString())?.n ?? 0;
}

function outcomeMessage(status: ContactMessageResult["status"], downgraded: boolean): string {
  const note = downgraded ? bt("b.pi.contact.notifyUserTool.5") : "";
  switch (status) {
    case "sent": return bt("b.pi.contact.notifyUserTool.6", { note });
    case "queued": return bt("b.pi.contact.notifyUserTool.7", { note });
    case "held": return bt("b.pi.contact.notifyUserTool.8", { note });
    case "capped": return bt("b.pi.contact.notifyUserTool.9", { note });
    case "app_delivered": return bt("b.pi.contact.notifyUserTool.10");
    case "not_configured": return bt("b.pi.contact.notifyUserTool.11");
    default: return bt("b.pi.contact.notifyUserTool.12", { note });
  }
}

function toolResult(details: NotifyUserOutcome): AgentToolResult<unknown> {
  return {
    content: [{ text: formatModelVisibleToolOutput(details, { source: "tool_output" }), type: "text" }],
    details
  };
}
