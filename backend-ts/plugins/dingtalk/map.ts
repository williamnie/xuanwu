/**
 * 钉钉来源插件的纯函数部分（TD-2 第 11 节）：dws 输出 ↔ TD-2 5.1 标准事件、history / send 的 dws 参数。
 * 移植自朱雀 `plugins/dingtalk/map.ts`，按玄武合同修改：
 *
 * - `chat.key` 一律用 dws 的 `conversation_id`（TD-1 10.1：朱雀把单聊 key 写成 `d:<发送人>`，
 *   本人发出的单聊消息全落进"和自己的会话"）。缺 `conversation_id` 的消息丢弃，绝不退回用发送方。
 * - 单聊的回复目标（对方 openDingtalkId）放在 `reply_target`，与会话 key 分开。本人在单聊里发的消息，
 *   发送方是本人，回复目标只认平台标识或这个会话里先前见过的对方。
 * - 去掉朱雀的「联系我」/ `owner` 逻辑（TD-6 再定）。
 *
 * dws 字段见 dws 仓库 `skills/multi/dingtalk-event/references/event-im-output.md`；
 * `+chat-messages` 的时间参数与返回字段尚待 P7 实测（TD-2 第 14 节）。
 */

import { messageText } from "./messageText.ts";
import { extractAttachments, type Attachment } from "./attachmentMap.ts";
export { extractAttachments, type Attachment } from "./attachmentMap.ts";

type Json = Record<string, unknown>;

export type ChatType = "direct" | "group";
export const LISTEN_KINDS = ["at-me", "all-direct", "all-group"] as const;
export const SEND_TEXT_MAX = 2000;
export const HISTORY_LIMIT_MAX = 100;

/** 发给 dws 的 ID 与幂等键：参数虽然不经 shell，但以 `-` 开头会被当成选项。 */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_:+=/.$-]*$/;
const SAFE_ID_MAX = 256;

export type ReplyTarget =
  | { chat: "group"; conversationId: string }
  | { chat: "direct"; openDingtalkId: string; conversationId: string };

/** TD-2 5.1 的事件行。 */
export type EventLine = {
  type: "event";
  id: string;
  occurred_at: string;
  chat: { key: string; type: ChatType; label: string };
  thread_key: string;
  sender: { key: string; name: string };
  is_self: boolean;
  text: string;
  reply_target: ReplyTarget | Json | null;
  hints: Json;
  url: null;
  attachments?: Attachment[];
};

/** 一个 `dws event +listen-im` 进程：参数、收到的消息属于哪种会话、是否就是 @我 的订阅。 */
export type Subscription = { args: string[]; chat: ChatType; mentionsSelf: boolean };

export type MapResult = { kind: "event"; line: EventLine } | { kind: "skip"; reason: string };

const str = (value: unknown): string =>
  typeof value === "string" ? value.trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : "";

const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});

function safe(value: string, field: string): string {
  if (value.length > SAFE_ID_MAX || !SAFE_ID.test(value)) throw new Error(`invalid ${field}: ${value.slice(0, 80)}`);
  return value;
}

/** 秒、毫秒、数字字符串、ISO 都认；认不出返回空串（由调用方决定丢弃）。 */
export function toIso(value: unknown): string {
  const raw = str(value);
  if (raw === "") return "";
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    if (!Number.isSafeInteger(n)) return "";
    return new Date(n > 1e12 ? n : n * 1000).toISOString();
  }
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? "" : new Date(parsed).toISOString();
}

/** 宿主把 `list` / `multi` 设置编码为 JSON 字符串数组；手工运行时也接受逗号分隔。 */
export function settingList(raw: string | undefined): string[] {
  const text = (raw ?? "").trim();
  if (text === "") return [];
  if (text.startsWith("[")) {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) throw new Error("setting must be a JSON array");
    return parsed.map((item) => str(item)).filter(Boolean);
  }
  return text.split(",").map((item) => item.trim()).filter(Boolean);
}

/** 设置 → 监听进程；每组参数起一个 `dws event +listen-im`（共用 dws 本地 bus 和一条云端长连接）。 */
export function listenSubscriptions(kinds: string[], groups: string[]): Subscription[] {
  const subscriptions: Subscription[] = [];
  const seen = new Set<string>();
  const add = (subscription: Subscription) => {
    const key = subscription.args.join(" ");
    if (seen.has(key)) return;
    seen.add(key);
    subscriptions.push(subscription);
  };
  for (const kind of kinds) {
    if (!(LISTEN_KINDS as readonly string[]).includes(kind)) throw new Error(`unknown kind: ${kind}`);
    add({ args: ["--kind", kind], chat: kind === "all-direct" ? "direct" : "group", mentionsSelf: kind === "at-me" });
  }
  for (const group of groups) add({ args: ["--kind", "group", "--chat-id", safe(group, "group id")], chat: "group", mentionsSelf: false });
  return subscriptions;
}

/**
 * 单聊会话 → 对方。只从对方发来的消息里学（发送方不是本人）；本人在单聊里发消息时据此给出回复目标。
 * 只在进程内存里，进程重启后要等对方再发一条才知道。
 */
export class PeerBook {
  private readonly peers = new Map<string, { openDingtalkId: string; name: string }>();

  learn(conversationId: string, openDingtalkId: string, name: string): void {
    if (conversationId === "" || openDingtalkId === "") return;
    this.peers.set(conversationId, { openDingtalkId, name });
  }

  get(conversationId: string): { openDingtalkId: string; name: string } | undefined {
    return this.peers.get(conversationId);
  }
}

/**
 * 钉钉自己的系统账号（通话记录等）以单聊形式推送，既不是人发来的消息，也读不了历史
 * （`+chat-messages` 对它退出码 1，会让补历史反复失败、插件显示降级）。按发送方名称丢弃。
 */
export const SYSTEM_SENDER_NAMES: ReadonlySet<string> = new Set(["钉钉电话"]);

/** `[图片消息](mediaId=@lQLP…)` 这类媒体占位：mediaId 对人和模型都没有意义，只留方括号里的类型。 */
export function cleanMediaPlaceholders(text: string): string {
  return text.replace(/\[([^\[\]\n]{1,16})\]\(mediaId=[^)\s]*\)/g, "[$1]");
}

/** 撤回、已读、表情回应等不是消息的事件。 */
function nonMessageReason(event: Json): string {
  const type = str(event.type).toLowerCase();
  if (/recall/.test(type) || event.recalled === true || event.is_recalled === true) return "recall";
  if (/(^|_)read(_|$)/.test(type) || str(event.reader_open_dingtalk_id) !== "") return "read_receipt";
  if (/reaction|emotion/.test(type)) return "reaction";
  return "";
}

/** dws 在媒体消息正文后附的下载提示（"注意：如需下载使用dws chat message download-media命令下载"）对人和模型都没用。 */
export function cleanDownloadHints(text: string): string {
  return text.replace(/\s*注意：如需下载使用\s*dws[^\n]*命令下载/g, "");
}

/** media 命令的输入：附件 ref（extractAttachments 生成）+ 宿主给的输出目录（绝对路径）。 */
export type MediaRequest = { messageId: string; conversationId: string; mediaId: string; outDir: string };

export function parseMediaRequest(line: string): MediaRequest {
  const parsed = obj(JSON.parse(line));
  const ref = obj(typeof parsed.ref === "string" ? JSON.parse(parsed.ref) : parsed.ref);
  const outDir = str(parsed.out_dir);
  if (!outDir.startsWith("/")) throw new Error("out_dir must be an absolute path");
  return {
    messageId: safe(str(ref.message_id), "message_id"),
    conversationId: str(ref.conversation_id) === "" ? "" : safe(str(ref.conversation_id), "conversation_id"),
    mediaId: mediaIdValue(str(ref.media_id)),
    outDir
  };
}

/** 钉钉 mediaId 形如 "@lQLP…" 或 "$iwEc…"；只允许这些字符，参数里一律用 --flag=value。 */
function mediaIdValue(value: string): string {
  if (value === "") return "";
  if (value.length > 512 || !/^[@$A-Za-z0-9][A-Za-z0-9_:+=/.$@-]*$/.test(value)) throw new Error("invalid media_id");
  return value;
}

/** 依次尝试的 dws 参数：先按消息取全部附件，有 mediaId 时再直接取那一个。 */
export function mediaArgs(request: MediaRequest): string[][] {
  const attempts = [["chat", "+messages-mget", `--msg-ids=${request.messageId}`, "--download-resources", "--output-dir=.", "--format", "json"]];
  if (request.mediaId !== "" && request.conversationId !== "") {
    attempts.push(["chat", "+messages-resource-download", "--type", "mediaId", `--resource-id=${request.mediaId}`,
      `--message-id=${request.messageId}`, `--open-conversation-id=${request.conversationId}`, "--output=./"]);
  }
  return attempts;
}

/** 事件里没带群名时的占位名（"群聊 …末 6 位"）；带这个前缀的会话名由 run.ts 用 dws 查一次群名替换。 */
export const GROUP_FALLBACK_PREFIX = "群聊 …";

/**
 * `dws chat +conversation-info --group <openConversationId> -f json` 的输出 → 群名（personal-agent-experience 10.3）。
 * 字段名没有公开约定，按常见的几个键在顶层、data、result 里找第一个非空字符串；找不到返回空串。
 */
export function groupTitleFromInfo(output: unknown): string {
  const root = obj(output);
  for (const candidate of [obj(obj(root.result).conversationInfo), root, obj(root.data), obj(root.result), obj(obj(root.data).conversation), obj(root.conversation)]) {
    for (const key of ["title", "name", "groupName", "group_name", "conversationTitle", "conversation_title", "chatName"]) {
      const value = str(candidate[key]);
      if (value !== "") return value.slice(0, 80);
    }
  }
  return "";
}

/** dws 查群名的参数；会话 ID 只允许安全字符。 */
export function groupInfoArgs(conversationId: string): string[] {
  return ["chat", "+conversation-info", `--group=${safe(conversationId, "conversationId")}`, "--format", "json"];
}

// 只读平台字段。显示名、正文中的 @、转发内容都不能确定收件人。
function evidence(item: Json, deleted: boolean, selfIds: readonly string[]): Json {
  const hints: Json = {};
  const idempotency = item.idempotencyKey ?? item.idempotency_key;
  if (typeof idempotency === "string") hints.idempotency_key = idempotency;
  const mentioned = item.atOpenDingTalkIds ?? item.at_open_dingtalk_ids;
  if (Array.isArray(mentioned)) {
    hints.mention_keys = mentioned;
    hints.mentions_self = mentioned.some(id => typeof id === "string" && selfIds.includes(id));
  }
  if (item.atAll === true || item.at_all === true) hints.at_all = true;
  if ((item.messageAiSendFlag ?? item.message_ai_send_flag) === "DWS") hints.delegated = true;
  const quote = obj(item.quotedMessage ?? item.quoted_message);
  const parent = str(item.quoted_message_id) || str(quote.messageId) || str(quote.message_id);
  if (parent) hints.quoted_message_id = parent;
  if (item.openMessageId || item.open_message_id) hints.open_id = str(item.openMessageId ?? item.open_message_id);
  if (quote.openMessageId) hints.quoted_open_id = str(quote.openMessageId);
  const rev = str(item.revision ?? item.updateTime ?? item.update_time);
  if (rev && /^\d{1,17}$/.test(rev)) hints.revision = rev;
  if (deleted) hints.unavailable = "deleted";
  const type = str(item.senderType ?? item.sender_type);
  if (type && type !== "user") hints.sender_type = type;
  return hints;
}

/** `dws event +listen-im` 的一行扁平 NDJSON → 5.1 事件行。 */
export function mapEvent(event: Json, subscription: Pick<Subscription, "chat" | "mentionsSelf">, selfIds: readonly string[], peers: PeerBook): MapResult {
  const nonMessage = nonMessageReason(event);
  const deleted = nonMessage === "recall" && process.env.XUANWU_CORE_WATCH === "1";
  if (nonMessage !== "" && !deleted) return { kind: "skip", reason: nonMessage };
  // 同一条消息可能从 at-me 和 all-group 两个订阅各来一次：用 message_id，宿主按 id 去重。
  const id = str(event.message_id) || str(event.event_id);
  if (id === "") return { kind: "skip", reason: "missing_id" };
  const content = deleted ? "已撤回" : str(event.content);
  if (content === "") return { kind: "skip", reason: "empty_content" };
  const conversationId = str(event.conversation_id);
  if (conversationId === "") return { kind: "skip", reason: "missing_conversation_id" };
  const occurredAt = toIso(event.create_time ?? event.event_time ?? event.timestamp);
  if (occurredAt === "") return { kind: "skip", reason: "invalid_time" };

  const senderId = str(event.sender_open_dingtalk_id ?? event.senderOpenDingTalkId);
  const senderName = str(event.sender) || str(event.sender_nick);
  const senderKey = senderId || (senderName === "" ? "" : `name:${senderName}`);
  if (senderKey === "") return { kind: "skip", reason: "missing_sender" };
  if (SYSTEM_SENDER_NAMES.has(senderName)) return { kind: "skip", reason: "system_sender" };
  const isSelf = senderId !== "" && selfIds.includes(senderId);

  let label: string;
  let replyTarget: ReplyTarget | null = null;
  if (subscription.chat === "group") {
    label = str(event.conversation_title) || str(event.conversation_name) || str(event.conversationTitle) || str(event.chat_name) || `${GROUP_FALLBACK_PREFIX}${conversationId.slice(-6)}`;
    replyTarget = { chat: "group", conversationId };
  } else if (!isSelf) {
    if (senderId !== "") {
      peers.learn(conversationId, senderId, senderName);
      replyTarget = { chat: "direct", openDingtalkId: senderId, conversationId };
    }
    // 只给对方的名字；"单聊 / 群"由页面按 chat.type 另外标，不写进名字（否则显示成"张三（单聊）（单聊）"）。
    label = senderName || senderId;
  } else {
    // 本人在单聊里发的：会话仍是这个 conversation_id；回复目标是对方，不是本人。
    const peer = peers.get(conversationId);
    const receivedBy = str(event.receiver_open_dingtalk_id ?? event.receiverOpenDingTalkId);
    const to = receivedBy || peer?.openDingtalkId;
    if (to && !selfIds.includes(to) && (!peer || peer.openDingtalkId === to))
      replyTarget = { chat: "direct", openDingtalkId: to, conversationId };
    label = peer?.name ?? "";
  }

  const body = messageText(cleanDownloadHints(cleanMediaPlaceholders(content)), event);
  const attachments = extractAttachments(content, id, conversationId);
  const hints: Json = { mentions_self: subscription.mentionsSelf, ...evidence(event, deleted, selfIds) };
  if (!str(event.message_id)) hints.event_id_only = true;
  if (body.quoted) hints.quoted = true;
  if (body.quotedId) hints.quoted_message_id = body.quotedId;
  if (body.forwarded > 0) hints.forwarded_count = body.forwarded;
  return {
    kind: "event",
    line: {
      type: "event",
      id,
      occurred_at: occurredAt,
      chat: { key: conversationId, type: subscription.chat, label },
      thread_key: "",
      sender: { key: senderKey, name: senderName || senderId },
      is_self: isSelf,
      text: body.text,
      reply_target: replyTarget,
      hints,
      url: null,
      ...(attachments.length ? { attachments } : {})
    }
  };
}

/** dws 非 0 退出时的一行原因：优先取 JSON 里的 message / error，其次 stderr / stdout 第一行非空内容。 */
export function dwsErrorSummary(stderr: string, stdout: string, code: number): string {
  for (const text of [stdout, stderr]) {
    try {
      const parsed = obj(JSON.parse(text.trim()));
      const error = parsed.error;
      const nested = typeof error === "object" && error !== null ? obj(error) : {};
      const message = str(parsed.message) || str(parsed.errmsg) || str(parsed.msg) || (typeof error === "string" ? error : "") ||
        str(nested.message) || str(nested.msg);
      const codeText = str(parsed.code) || str(parsed.errcode) || str(nested.code);
      if (message !== "") return (codeText !== "" ? `${codeText}: ${message}` : message).replace(/\s+/g, " ").slice(0, 300);
    } catch { /* 不是 JSON */ }
  }
  const line = `${stderr}\n${stdout}`.split(/\r?\n/).map((item) => item.trim()).find((item) => item !== "" && !/^[{}\[\],]+$/.test(item));
  return (line ?? `dws exited with code ${code}`).slice(0, 300);
}

/** TD-2 6.1 的 history 请求。 */
export type HistoryRequest = {
  chat: { key: string; type: string; label?: string };
  reply_target: Json | null;
  start: string;
  end: string;
  limit: number;
  require_complete?: boolean;
  watch_account?: string;
};

function isoArg(value: unknown, field: string): string {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(parsed)) throw new Error(`invalid ${field}: ${String(value)}`);
  return new Date(parsed).toISOString();
}

/** history 请求 → `dws chat +chat-messages` 参数：[start, end) 里最近的 limit 条。 */
export function historyArgs(request: HistoryRequest): string[] {
  const chat = obj(request.chat);
  const target = obj(request.reply_target);
  let flag: string;
  if (chat.type === "group") {
    // 群：chat.key 就是 conversation_id。
    flag = `--group=${safe(str(chat.key) || str(target.conversationId), "conversationId")}`;
  } else if (chat.type === "direct") {
    // 单聊：+chat-messages 按对方 openDingtalkId 读；只有本人消息、还不知道对方时读不了。
    const peer = str(target.openDingtalkId);
    if (peer === "") throw new Error("direct chat history requires reply_target.openDingtalkId");
    flag = `--open-dingtalk-id=${safe(peer, "openDingtalkId")}`;
  } else {
    throw new Error(`unsupported chat type: ${String(chat.type)}`);
  }
  const start = isoArg(request.start, "start");
  const end = isoArg(request.end, "end");
  if (Date.parse(start) > Date.parse(end)) throw new Error("start must not be after end");
  const limit = request.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > HISTORY_LIMIT_MAX) throw new Error(`invalid limit: ${String(limit)}`);
  return [
    "chat", "+chat-messages", flag,
    `--start=${start}`, `--end=${end}`,
    "--order=desc", "--page-all", "--page-limit=5", `--max-results=${limit}`, "--no-reactions", "--format=json"
  ];
}

/**
 * `+chat-messages --format json` 的输出 → 5.1 事件行（包含本人发的，按 DWS_SELF_ID 认）。
 * 会话与回复目标取请求里的（history 只读一个会话），撤回的、空的、缺 id 或时间的消息跳过。
 */
export function mapHistory(output: unknown, request: HistoryRequest, selfIds: readonly string[]): EventLine[] {
  const root = obj(output);
  const inner = obj(root.result ?? root.data);
  const messages = Array.isArray(root.messages) ? root.messages : Array.isArray(inner.messages) ? inner.messages : [];
  const chatType: ChatType = request.chat.type === "group" ? "group" : "direct";
  const target = Object.keys(obj(request.reply_target)).length > 0 ? obj(request.reply_target) : null;
  const lines: EventLine[] = [];
  for (const raw of messages) {
    const item = obj(raw);
    const deleted = item.recalled === true || item.isRecalled === true;
    if (deleted && process.env.XUANWU_CORE_WATCH !== "1") continue;
    const id = str(item.messageId) || str(item.message_id);
    const text = deleted ? "已撤回" : str(item.text) || str(item.content);
    const occurredAt = toIso(item.createTime ?? item.create_time);
    if (id === "" || text === "" || occurredAt === "") continue;
    const who = item.sender;
    const senderName = typeof who === "object" && who !== null ? str(obj(who).name) || str(obj(who).nick) : str(who);
    const senderId = str(item.senderOpenDingTalkId) || str(item.senderId) || (typeof who === "object" && who !== null ? str(obj(who).openDingtalkId) : "");
    const senderKey = senderId || (senderName === "" ? "" : `name:${senderName}`);
    if (senderKey === "" || SYSTEM_SENDER_NAMES.has(senderName)) continue;
    let body = cleanDownloadHints(cleanMediaPlaceholders(text));
    const attachments = extractAttachments(text, id, request.chat.key);
    const quoted = obj(item.quotedMessage);
    const hints = evidence(item, deleted, selfIds);
    if (!deleted && str(quoted.text) !== "") {
      body += `\n> 引用 ${str(quoted.sender) || "unknown"}：${str(quoted.text)}`;
      hints.quoted = true;
    }
    lines.push({
      type: "event",
      id,
      occurred_at: occurredAt,
      chat: { key: request.chat.key, type: chatType, label: str(request.chat.label) },
      thread_key: "",
      sender: { key: senderKey, name: senderName || senderId },
      is_self: senderId !== "" && selfIds.includes(senderId),
      text: body,
      reply_target: target,
      hints,
      url: null,
      ...(attachments.length ? { attachments } : {})
    });
  }
  return lines;
}

/** TD-2 6.2 的 send 请求（宿主从 OutboundEnvelope 生成）。 */
export type SendRequest = { idempotency_key: string; reply_target: unknown; text: string; quote_ref?: string; reaction?: "OK" };

/**
 * send 请求 → `dws chat message send` 参数。群发回原群，单聊发给对方 openDingtalkId。
 * 都用 `--flag=value`：内容以 `-` 开头也不会被当成选项。幂等键原样交给 dws，重试不会重复投递。
 * `quote_ref` 暂不使用（dws 是否支持引用回复待 P7 核实）。
 */
export function sendArgs(request: SendRequest): string[] {
  const key = str(request.idempotency_key);
  if (key === "") throw new Error("missing idempotency_key");
  const text = typeof request.text === "string" ? request.text : "";
  if (request.reaction !== undefined) {
    if (request.reaction !== "OK" || text !== "") throw new Error("invalid start reaction");
    const target = obj(request.reply_target);
    return ["chat", "+messages-add-emoji", `--conversation-id=${safe(str(target.conversationId), "conversationId")}`,
      `--msg-id=${safe(str(target.messageId), "messageId")}`, "--emoji=OK", "--yes", "--format=json"];
  }
  if (text.trim() === "") throw new Error("message is empty");
  if ([...text].length > SEND_TEXT_MAX) throw new Error(`message exceeds ${SEND_TEXT_MAX} characters`);
  const target = obj(request.reply_target);
  let flag: string;
  if (target.chat === "group" && str(target.conversationId) !== "") {
    flag = `--conversation-id=${safe(str(target.conversationId), "conversationId")}`;
  } else if (target.chat === "direct" && str(target.openDingtalkId) !== "") {
    flag = `--open-dingtalk-id=${safe(str(target.openDingtalkId), "openDingtalkId")}`;
  } else {
    throw new Error("unsupported reply_target");
  }
  return ["chat", "message", "send", flag, `--content=${text}`, `--idempotency-key=${safe(key, "idempotency_key")}`];
}

/** 从 `dws chat message send` 的输出里找消息 id，作为回执的 provider_message_ref（找不到返回空串）。 */
export function sendReceiptRef(stdout: string): string {
  const candidates: Json[] = [];
  for (const chunk of [stdout, ...stdout.split("\n")]) {
    try {
      const parsed = obj(JSON.parse(chunk.trim()));
      candidates.push(parsed, obj(parsed.result), obj(parsed.data));
    } catch {
      // 不是 JSON
    }
  }
  for (const candidate of candidates) {
    for (const field of ["messageId", "message_id", "openMessageId", "msgId"]) {
      const value = str(candidate[field]);
      if (value !== "") return value;
    }
  }
  return "";
}

/** `dws auth status --format json` 是否明确表示没登录；认不出的输出不算。 */
export function dwsSignedOut(stdout: string): boolean {
  try {
    const status = JSON.parse(stdout) as { authenticated?: unknown; reason?: unknown };
    return status.authenticated === false && !status.reason;
  } catch {
    return false;
  }
}
