import { existsSync } from "node:fs";
import { open } from "node:fs/promises";
import { PiHistoryLimitError, piJsonlLines } from "../../providers/pi/sessionFileReader.ts";
import type { PiConversation } from "../../db/repositories/pi.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString, objectValue } from "../../util/values.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { listPiConversations } from "../../db/repositories/pi/conversations.ts";
import { ensureConversationTitle, isGeneratedConversationTitle } from "./piConversationView.ts";
import { stripAttachedFilesBlock } from "./piConversationImages.ts";
import { APP_NOTICE_CUSTOM_TYPE, appNoticeSyncState, pendingAppNotices, type SessionEntryLike } from "../../app/appNoticeSessionSync.ts";
import { MOBILE_CONVERSATION_ID } from "../../pi/brain/brainPromptSection.ts";
import { toolActivityLabel, type ToolActivity } from "../../pi/runtime/toolActivity.ts";
import { bt } from "../../i18n/text.ts";

const LEGACY_APP_SUPPORT_SEGMENT = "/codex-issue-runner-bun-live/";
const XUANWU_APP_SUPPORT_SEGMENT = "/xuanwu-bun-live/";
const PI_CONVERSATION_TEXT_BYTES = 32 * 1024 * 1024;
export const PI_CONVERSATION_MESSAGE_LIMIT = 10_000;

type PiConversationTranscriptItem = {
  created_at: string;
  id: string;
  meta: { conversation_id: string; pi_session_id: string };
  role: string;
  text: string;
  /** 这条回复之前、本回合里玄武调用过的工具（只有名字、参数摘要和状态）。 */
  tools?: ToolActivity[];
};

export async function piConversationDetail(conversation: PiConversation, db?: RunnerDatabase): Promise<PiConversation & {
  message_count: number;
  transcript: PiConversationTranscriptItem[];
}> {
  const entries: SessionEntryLike[] = [];
  const transcript = await readPiConversationTranscript(conversation, entries);
  if (db && conversation.id === MOBILE_CONVERSATION_ID) {
    // 手机上玄武主动发的、下一回合才会补进会话的消息，网页先按手机信息流补显示。
    for (const notice of pendingAppNotices(db, appNoticeSyncState(entries))) {
      transcript.push({ id: `app-notice:${notice.id}`, role: "assistant", text: notice.text, created_at: notice.created_at,
        meta: { conversation_id: conversation.id, pi_session_id: conversation.pi_session_id } });
    }
  }
  return { ...conversation, message_count: transcript.length, transcript };
}

async function readPiConversationTranscript(conversation: PiConversation, entries?: SessionEntryLike[]): Promise<PiConversationTranscriptItem[]> {
  const file = resolvePiConversationSessionFile(conversation.session_file);
  if (file === "") return [];
  try {
    const handle = await open(file, "r");
    try {
      const transcript: PiConversationTranscriptItem[] = [];
      let index = 0;
      let textBytes = 0;
      const pending = { tools: [] as ToolActivity[], tellUser: "" };
      for await (const line of piJsonlLines(handle, (await handle.stat()).size)) {
        const item = transcriptItemFromLine(line.text, conversation, index++, entries, pending);
        if (item) {
          textBytes += Buffer.byteLength(item.text, "utf8");
          if (textBytes > PI_CONVERSATION_TEXT_BYTES || transcript.length >= PI_CONVERSATION_MESSAGE_LIMIT) {
            throw new PiHistoryLimitError("Pi conversation transcript exceeds 32 MiB text or 10000 messages; archive or split this conversation");
          }
          transcript.push(item);
        }
      }
      return transcript;
    } finally {
      await handle.close();
    }
  } catch (error) {
    // 预算拒绝必须告知调用方，不能把完整历史伪装成空会话。
    if (error instanceof PiHistoryLimitError) throw error;
    return [];
  }
}

export function resolvePiConversationSessionFile(value: string): string {
  const file = value.trim();
  if (file === "" || existsSync(file)) return file;
  const migrated = file.replace(LEGACY_APP_SUPPORT_SEGMENT, XUANWU_APP_SUPPORT_SEGMENT);
  return migrated !== file && existsSync(migrated) ? migrated : file;
}

/** 只在 Core 启动后运行。按会话顺序扫描文件头，不在列表请求或写事务里读取转录。 */
export async function backfillPiConversationTitles(db: RunnerDatabase): Promise<void> {
  if (db.readonly) return;
  for (const conversation of listPiConversations(db).filter(isGeneratedConversationTitle)) {
    const path = resolvePiConversationSessionFile(conversation.session_file);
    if (!path.endsWith(".jsonl")) continue;
    let handle;
    try {
      handle = await open(path, "r");
      const stat = await handle.stat();
      if (!stat.isFile()) continue;
      for await (const line of piJsonlLines(handle, Math.min(stat.size, 256 * 1024))) {
        const row = parseJsonLine(line.text);
        const message = objectValue(row.message);
        if (row.type !== "message" || message.role !== "user") continue;
        const text = collectMessageText(message.content);
        if (text && ensureConversationTitle(db, conversation, text).title !== conversation.title) break;
      }
    } catch {
      // 历史文件可能已迁走；保留可识别的列表后备，下一次真实输入仍可命名。
    } finally { await handle?.close(); }
  }
}

function transcriptItemFromLine(
  line: string,
  conversation: PiConversation,
  index: number,
  entries: SessionEntryLike[] | undefined,
  pending: { tools: ToolActivity[]; tellUser: string }
): PiConversationTranscriptItem | null {
  const entry = parseJsonLine(line);
  const pendingTools = pending.tools;
  if (entry.type === "message" || entry.type === "custom_message") entries?.push(entry);
  if (entry.type === "custom_message") pending.tellUser = "";
  if (entry.type === "custom_message" && entry.customType === APP_NOTICE_CUSTOM_TYPE) return appNoticeTranscriptItem(entry, conversation, index);
  if (entry.type !== "message") return null;
  const message = objectValue(entry.message);
  const role = cleanString(message.role);
  if (role === "toolResult") {
    const tool = pendingTools.find(item => item.id === cleanString(message.toolCallId));
    if (tool) tool.state = message.isError === true ? "error" : "done";
    const text = cleanString(objectValue(message.details).tell_user);
    if (text && !message.isError) pending.tellUser = text;
    return null;
  }
  if (role !== "user" && role !== "assistant") return null;
  if (role === "user") { pendingTools.length = 0; pending.tellUser = ""; }
  const error = cleanString(message.errorMessage);
  // 和 piConversationResultText 一样，正常结束却没说话时，展示本回合最后一条成功工具的交代。
  const finished = role === "assistant" && message.stopReason === "stop";
  const raw = messageText(message, error) || (finished ? pending.tellUser : "");
  if (finished) pending.tellUser = "";
  const text = role === "user" ? stripAttachedFilesBlock(raw) : raw;
  // 工具记在它之后的那条回复上：同一条消息里先说「我查一下」再调工具时，工具归下一条回复。
  const tools = role === "assistant" && text !== "" ? pendingTools.splice(0) : [];
  if (role === "assistant") pendingTools.push(...toolCallsOf(message.content));
  if (text === "") return null;
  return {
    id: cleanString(entry.id) || `${conversation.id}-${index}`,
    role: role === "assistant" && error !== "" ? "error" : role,
    text,
    created_at: cleanString(entry.timestamp),
    meta: { conversation_id: conversation.id, pi_session_id: conversation.pi_session_id },
    ...(tools.length ? { tools } : {})
  };
}

function toolCallsOf(content: unknown): ToolActivity[] {
  if (!Array.isArray(content)) return [];
  return content.map(objectValue).filter(block => block.type === "toolCall" && cleanString(block.id) !== "").map(block => ({
    id: cleanString(block.id), name: cleanString(block.name), label: toolActivityLabel(block.arguments), state: "done" as const
  }));
}

/** 补进会话的手机主动消息：网页按玄武的话显示原文，不显示给模型看的前缀。 */
function appNoticeTranscriptItem(entry: Record<string, unknown>, conversation: PiConversation, index: number): PiConversationTranscriptItem | null {
  const details = objectValue(entry.details);
  const text = cleanString(details.text);
  if (text === "") return null;
  return {
    id: cleanString(entry.id) || `${conversation.id}-${index}`,
    role: "assistant",
    text,
    created_at: cleanString(details.created_at) || cleanString(entry.timestamp),
    meta: { conversation_id: conversation.id, pi_session_id: conversation.pi_session_id }
  };
}

function parseJsonLine(line: string): Record<string, unknown> {
  const text = line.trim();
  if (text === "") return {};
  try {
    return objectValue(JSON.parse(text));
  } catch {
    return {};
  }
}

function messageText(message: Record<string, unknown>, error: string): string {
  const text = collectMessageText(message.content);
  if (text !== "") return text;
  return error === "" ? "" : bt("b.http.pi.piConversationTranscript.1", { redactSensitiveText: redactSensitiveText(error) });
}

function collectMessageText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content.map(contentBlockText).filter((text) => text !== "").join("\n").trim();
}

function contentBlockText(block: unknown): string {
  return cleanString(objectValue(block).text);
}
