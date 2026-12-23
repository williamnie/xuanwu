import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiConversation, type PiConversation } from "../../db/repositories/pi.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import type { PiRuntimeSession } from "./piRuntime.ts";
import { type PiTurnSessionEvent } from "./piSessionEvents.ts";
import { cleanString } from "../../util/values.ts";
import { mergeToolActivity, type ToolActivity } from "../../pi/runtime/toolActivity.ts";
import { bt } from "../../i18n/text.ts";

/** Runner Chat conversation presentation: titles, live-turn runtime state and result text. */

export const PI_TURN_HEARTBEAT_MS = 15_000;

type ActivePiRun = {
  /** False once the turn has absorbed its last queued message; later steers must wait for the next turn. */
  acceptingSteer: boolean;
  session: PiRuntimeSession["session"];
  /** Steers still running the session's input handlers; the turn waits for them before closing. */
  steers: Set<Promise<unknown>>;
  startedAt: string;
  text: string;
  /** 本回合到目前为止调用过的工具；中途刷新页面时据此恢复执行摘要。 */
  tools?: ToolActivity[];
  turnID: string;
  updatedAt: string;
};

export const activePiRuns = new Map<string, ActivePiRun>();

export function ensureConversationTitle(
  db: RunnerDatabase,
  conversation: PiConversation,
  prompt: string
): PiConversation {
  if (!isGeneratedConversationTitle(conversation)) return conversation;
  const title = deriveConversationTitle(prompt);
  if (title === "" || title === conversation.title) return conversation;
  // 标题索引不能改变旧会话的活动顺序，也不能覆盖并发改名或已轮换的转录。
  const changed = db.sqlite.run("update pi_conversations set title=? where id=? and title=? and session_file=?",
    [title, conversation.id, conversation.title, conversation.session_file]);
  return changed.changes ? { ...conversation, title } : getPiConversation(db, conversation.id) ?? conversation;
}

export function isGeneratedConversationTitle(conversation: Pick<PiConversation, "id" | "title" | "project_id">): boolean {
  const text = cleanString(conversation.title);
  if (["", "Runner", "New conversation", "新建对话"].includes(text)) return true;
  const id = conversation.id.toLowerCase();
  const runnerRef = /^Runner\s*·\s*(.+)$/.exec(text)?.[1];
  if (runnerRef && (runnerRef === conversation.id || runnerRef === conversation.project_id)) return true;
  if (id.startsWith("feishu-")) return /^(?:Feishu|Feishu\s*·\s*(?:oc_|ou_|om_|chat[-_:])\S+)$/i.test(text);
  if (id.startsWith("telegram-")) return /^(?:Telegram|Telegram\s*·\s*-?\d+)$/i.test(text);
  if (id.startsWith("dingtalk-")) return /^(?:DingTalk|DingTalk\s*·\s*(?:cid|od[-_])\S+)$/i.test(text);
  return false;
}

function deriveConversationTitle(prompt: string): string {
  // IM 将一串连续输入拼成一轮，标题取第一条原话，略过供模型阅读的合并说明。
  const first = /^The user sent \d+ messages in a row in this conversation[^\n]*\n\n\[1\/\d+\] message=[^\n]*\n([\s\S]*?)(?:\n\n\[\d+\/\d+|$)/.exec(prompt);
  const request = cleanString(first?.[1] ?? prompt)
    .replace(/^目标项目：@project:[^\n]+\r?\n项目路径：[^\n]*\r?\n\s*/, "")
    .replace(/^<runner_ui_context>[\s\S]*?<\/runner_ui_context>\s*/, "");
  const text = redactSensitiveText(request)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)]\([^)]+\)/g, "$1")
    .replace(/[*_~>#-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return truncateTitle(text);
}

function truncateTitle(text: string): string {
  const limit = 48;
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function piConversationRuntimeView(conversation: PiConversation) {
  const active = activePiRuns.get(conversation.id);
  return {
    ...conversation,
    active_turn_id: active?.turnID ?? "",
    last_activity_at: active?.updatedAt || conversation.updated_at,
    runtime_status: active ? "running" as const : "idle" as const,
    turn_started_at: active?.startedAt ?? ""
  };
}

export function piConversationRuntimeState(conversation: PiConversation) {
  const active = activePiRuns.get(conversation.id);
  return {
    active_text: active?.text ?? "",
    active_tools: active?.tools ?? [],
    active_turn_id: active?.turnID ?? "",
    last_activity_at: active?.updatedAt || conversation.updated_at,
    runtime_status: active ? "running" as const : "idle" as const,
    turn_started_at: active?.startedAt ?? ""
  };
}

export function comparePiConversationActivity(
  left: ReturnType<typeof piConversationRuntimeView>,
  right: ReturnType<typeof piConversationRuntimeView>
): number {
  if (left.runtime_status !== right.runtime_status) return left.runtime_status === "running" ? -1 : 1;
  return right.last_activity_at.localeCompare(left.last_activity_at) || left.id.localeCompare(right.id);
}

export function recordActivePiTurnEvent(conversationID: string, event: PiTurnSessionEvent | undefined): void {
  const active = activePiRuns.get(conversationID);
  if (!active || !event) return;
  if (event.type === "assistant_text_delta") active.text += event.delta;
  if (event.type === "tool") active.tools = mergeToolActivity(active.tools ?? [], event.tool);
  active.updatedAt = new Date().toISOString();
}

export function piConversationResultText(session: AgentSession): string {
  const text = session.getLastAssistantText();
  if (text) return text;
  const error = session.state.errorMessage || lastAssistantErrorMessage(session);
  if (error === "Request was aborted") return "";
  return error ? bt("b.http.pi.piConversationView.1", { redactSensitiveText: redactSensitiveText(error) }) : toolTellUser(session);
}

/** 模型办完事却一个字没说（低端模型偶尔会）：用工具写好的那句 tell_user，主人不会对着空白。只看这一回合。 */
function toolTellUser(session: AgentSession): string {
  for (const message of session.state.messages.slice().reverse()) {
    if (message.role === "user" || message.role === "custom") return "";
    if (message.role !== "toolResult" || message.isError) continue;
    const text = (message.details as { tell_user?: unknown } | undefined)?.tell_user;
    if (typeof text === "string" && text.trim() !== "") return text.trim();
  }
  return "";
}

export function lastAssistantErrorMessage(session: AgentSession): string {
  const messages = session.state.messages.slice().reverse();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const error = message.errorMessage?.trim();
    if (error) return error;
  }
  return "";
}
