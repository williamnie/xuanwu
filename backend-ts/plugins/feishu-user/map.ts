/**
 * 飞书（本人）来源插件的纯函数部分（TD-2 第 11 节）：lark-cli 输出 ↔ TD-2 5.1 标准事件、各命令的 lark-cli 参数。
 * 移植自朱雀 `plugins/feishu/lib.ts` 的「你本人」那半，按玄武合同修改：
 *
 * - 去掉机器人路径（`event consume … --as bot`、`+messages-reply --as bot`、「联系我」）：飞书机器人是玄武的原生 channel。
 * - 跳过你和机器人的单聊：那里的话是对玄武说的（对话入口），不能被这里当成本人消息或外部消息收进 Inbox。
 *   单聊失败即关闭：确认对方是真人才收（见 ChatBook）。
 * - `chat.key` 一律用飞书 `chat_id`（单聊也是 oc_ 开头的会话 ID），绝不用发送方；`is_self` 按本人 open_id 判断。
 * - `reply_target` 只放会话 `chat_id`：以本人身份发回原会话。
 * - 时间认不出的消息丢弃（朱雀用当前时间顶上）。
 *
 * lark-cli 字段沿用朱雀的用法（`im +messages-search` / `+chat-messages-list` 的 `messages[]`），待 P9 实测核对。
 */
import { createHash } from "node:crypto";

type Json = Record<string, unknown>;

export type ChatType = "direct" | "group";
export const LARK = "lark-cli";
export const KINDS = ["at-me", "all-direct", "all-group"] as const;
export const SEND_TEXT_MAX = 2000;
export const HISTORY_LIMIT_MAX = 100;
/** `+chat-messages-list` 单页上限（朱雀按 50 用）。 */
export const HISTORY_PAGE_MAX = 50;
/** 搜索索引有延迟：每次往前多拉这么久（朱雀做法，TD-2 第 11 节）。 */
export const OVERLAP_MS = 5 * 60_000;
/** 停了很久再启动时，最多补这么久。 */
export const MAX_CATCHUP_MS = 24 * 3600_000;
/** 飞书幂等键上限 50 字符。 */
const IDEMPOTENCY_MAX = 50;

/** 以你本人身份读消息、发消息要的权限（`auth login --scope` 与 `auth check --scope`）。 */
export const USER_SCOPES = [
  "search:message",
  "im:message.p2p_msg:get_as_user",
  "im:message.group_msg:get_as_user",
  "im:chat:read",
  "contact:user.base:readonly",
  "im:message",
  "im:message.send_as_user"
];

/** 不让 lark-cli 往输出里塞升级提示。 */
export const LARK_ENV = { LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1", LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1" };

export type ReplyTarget = { chat_id: string };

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
  reply_target: ReplyTarget | null;
  hints: Json;
  url: null;
};

export type Identity = { selfIds: readonly string[]; botChats: readonly string[]; botOpenIds: readonly string[] };

const str = (value: unknown): string =>
  typeof value === "string" ? value.trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : "";

const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});

function safeId(value: string, prefix: string, field: string): string {
  if (value.length > 128 || !new RegExp(`^${prefix}[A-Za-z0-9_-]+$`).test(value)) throw new Error(`invalid ${field}: ${value.slice(0, 80)}`);
  return value;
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

export function settingBool(raw: string | undefined, fallback: boolean): boolean {
  const text = (raw ?? "").trim();
  return text === "" ? fallback : text === "true" || text === "1";
}

/** lark-cli 的 JSON 信封 `{"ok":true,"data":…}`；失败信封或不是 JSON 时抛错。 */
export function envelopeData(stdout: string): Json {
  let parsed: Json;
  try {
    parsed = obj(JSON.parse(stdout));
  } catch {
    throw new Error(`lark-cli 输出不是 JSON：${stdout.slice(0, 200)}`);
  }
  if (parsed.ok !== true) throw new Error(`lark-cli 失败：${str(obj(parsed.error).message) || stdout.slice(0, 200)}`);
  return obj(parsed.data);
}

/** 带本地时区偏移的 ISO 时间（messages-search 要求带偏移）。时区取进程的 TZ。 */
export function localIso(date: Date): string {
  const pad = (n: number) => String(Math.trunc(Math.abs(n))).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${offset >= 0 ? "+" : "-"}${pad(offset / 60)}:${pad(offset % 60)}`;
}

/** 毫秒、秒、lark-cli 格式化过的本地时间「2026-10-20 14:03」、ISO 都认；认不出返回空串（调用方丢弃）。 */
export function toIso(value: unknown): string {
  const raw = str(value);
  if (raw === "") return "";
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    if (!Number.isSafeInteger(n)) return "";
    return new Date(n > 1e12 ? n : n * 1000).toISOString();
  }
  const local = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
  if (local) {
    const [, y, mo, d, h, mi, s] = local.map(Number) as number[];
    const date = new Date(y!, mo! - 1, d!, h!, mi!, Number.isNaN(s) ? 0 : s!);
    return Number.isNaN(date.getTime()) ? "" : date.toISOString();
  }
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? "" : new Date(parsed).toISOString();
}

/** 一条 lark-cli 读出的消息（search 与 chat-messages-list 同一格式）的公共字段；不是可用消息时返回跳过原因。 */
function messageFields(item: Json, selfIds: readonly string[]):
  | { ok: true; id: string; chatId: string; occurredAt: string; senderKey: string; senderName: string; senderType: string; isSelf: boolean; text: string; threadKey: string }
  | { ok: false; reason: string } {
  const id = str(item.message_id);
  if (id === "") return { ok: false, reason: "missing_id" };
  if (item.deleted === true && process.env.XUANWU_CORE_WATCH !== "1") return { ok: false, reason: "deleted" };
  const sender = obj(item.sender);
  const senderId = str(sender.id) || str(sender.open_id);
  const senderName = str(sender.name);
  const senderKey = senderId || (senderName === "" ? "" : `name:${senderName}`);
  if (senderKey === "") return { ok: false, reason: "missing_sender" };
  const content = item.deleted === true ? "已撤回" : str(item.content);
  const text = content || (str(item.msg_type) === "" ? "" : `[${str(item.msg_type)} 消息]`);
  if (text === "") return { ok: false, reason: "empty_content" };
  const occurredAt = toIso(item.create_time);
  if (occurredAt === "") return { ok: false, reason: "invalid_time" };
  return {
    ok: true,
    id,
    chatId: str(item.chat_id),
    occurredAt,
    senderKey,
    senderName: senderName || senderId,
    senderType: str(sender.sender_type),
    isSelf: senderId !== "" && selfIds.includes(senderId),
    text,
    threadKey: str(item.thread_id)
  };
}

function messagesOf(data: unknown): Json[] {
  const messages = obj(data).messages;
  return Array.isArray(messages) ? messages.map(obj) : [];
}

/**
 * 单聊分类账（TD-2 11.2）：哪些单聊已确认是和真人的（`peers`），哪些已确认是和机器人 / 应用的（`bots`）。
 * 由 run.ts 持久化在插件自己的状态文件里，跨次运行累积。
 *
 * **失败即关闭**：飞书 open_id 按应用区分，玄武机器人与 lark-cli 不是同一个应用时，插件无法从 open_id 认出
 * 玄武机器人。所以单聊不是"认不出机器人就当真人"，而是"确认是真人才收"：
 *
 * - `bots`：设置 `FEISHU_BOT_CHATS` 里的会话；对方 open_id 等于 lark-cli 应用自身机器人的会话；以及出现过
 *   `sender_type` 为 `app` / `bot` 的发言的单聊（玄武机器人一回话就被认出）。整段跳过，永不输出。
 * - `peers`：出现过对方（不是本人、`sender_type = user`）发言的单聊。机器人单聊里除了本人只有机器人，
 *   不可能出现别的真人用户，所以这是正向确认。`bots` 优先于 `peers`。
 * - 两者都不是的单聊（只有本人的发言，或发言缺 `sender_type`）：消息不输出（`unconfirmed_direct`），
 *   等对方说话确认后再收；之前本人的话可经 history 读回当上下文。
 */
export type ChatBook = { bots: Set<string>; peers: Set<string> };

export const CHAT_BOOK_MAX = 5000;

export function emptyChatBook(): ChatBook {
  return { bots: new Set(), peers: new Set() };
}

/** 状态文件内容 → 分类账；认不出的内容当空账（失败即关闭：只会少收，不会多收）。 */
export function parseChatBook(raw: unknown): ChatBook {
  const value = obj(raw);
  const list = (items: unknown) => (Array.isArray(items) ? items.map(str).filter((id) => id.startsWith("oc_")) : []);
  return { bots: new Set(list(value.bots)), peers: new Set(list(value.peers)) };
}

/** 分类账 → 状态文件内容；各保留最近 CHAT_BOOK_MAX 个（被挤掉的真人单聊要等对方再说话才重新确认）。 */
export function serializeChatBook(book: ChatBook): { bots: string[]; peers: string[] } {
  return { bots: [...book.bots].slice(-CHAT_BOOK_MAX), peers: [...book.peers].slice(-CHAT_BOOK_MAX) };
}

const BOT_SENDER_TYPES = new Set(["app", "bot"]);

/** 用这一轮搜到的消息更新分类账（先于映射跑，同一轮里机器人的回话也能挡住本人更早的话）。 */
export function learnDirectChats(items: readonly Json[], identity: Identity, book: ChatBook): void {
  for (const item of items) {
    if (str(item.chat_type) !== "p2p") continue;
    const chatId = str(item.chat_id);
    if (chatId === "") continue;
    const partner = str(obj(item.chat_partner).open_id);
    const sender = obj(item.sender);
    const senderId = str(sender.id) || str(sender.open_id);
    const senderType = str(sender.sender_type);
    if (identity.botChats.includes(chatId) || (partner !== "" && identity.botOpenIds.includes(partner)) || BOT_SENDER_TYPES.has(senderType)
      || (senderId !== "" && identity.botOpenIds.includes(senderId))) {
      book.bots.add(chatId);
      book.peers.delete(chatId);
      continue;
    }
    const explicit = partner.startsWith("ou_") && !identity.selfIds.includes(partner) && obj(item.chat_partner).sender_type === "user";
    if ((explicit || senderType === "user" && senderId !== "" && !identity.selfIds.includes(senderId)) && !book.bots.has(chatId)) {
      book.peers.delete(chatId);
      book.peers.add(chatId);
    }
  }
}

/** 单聊能否输出：`bot_chat`（机器人单聊）、`unconfirmed_direct`（还没确认是真人）或空串（可以）。 */
export function directChatVerdict(item: Json, identity: Identity, book: ChatBook): "" | "bot_chat" | "unconfirmed_direct" {
  if (str(item.chat_type) !== "p2p") return "";
  const chatId = str(item.chat_id);
  if (chatId === "") return ""; // 由映射按 missing_chat_id 丢弃
  const partner = str(obj(item.chat_partner).open_id);
  if (identity.botChats.includes(chatId) || (partner !== "" && identity.botOpenIds.includes(partner)) || book.bots.has(chatId)) return "bot_chat";
  return book.peers.has(chatId) ? "" : "unconfirmed_direct";
}

export type MapResult = { kind: "event"; line: EventLine } | { kind: "skip"; reason: string };

function evidence(item: Json, self: boolean, direct: boolean): Json {
  const hints: Json = {};
  const partner = str(obj(item.chat_partner).open_id);
  if (direct && self && partner.startsWith("ou_")) hints.recipient_key = partner;
  if (!direct && Array.isArray(item.mentions)) hints.mention_keys = item.mentions.map(one => {
    const id = obj(one).id;
    const key = str(obj(id).open_id) || str(obj(one).open_id) || str(id);
    return key.startsWith("ou_") ? key : "";
  });
  if (str(item.parent_id)) hints.quoted_message_id = str(item.parent_id);
  const revision = str(item.revision ?? item.update_time);
  if (/^\d{1,17}$/.test(revision)) hints.revision = revision;
  if (item.deleted === true) hints.unavailable = "deleted";
  return hints;
}

/**
 * `im +messages-search --as user` 的一条 → 5.1 事件行。只收 `sender_type = user` 的发言（缺字段也不收），
 * 机器人 / 应用发的跳过，包括玄武自己的机器人在群里说的话；单聊按 `book` 判断（见 ChatBook）。
 */
export function mapSearchItem(raw: unknown, identity: Identity, mentionsSelf: boolean, book: ChatBook): MapResult {
  const item = obj(raw);
  const verdict = directChatVerdict(item, identity, book);
  if (verdict !== "") return { kind: "skip", reason: verdict };
  const fields = messageFields(item, identity.selfIds);
  if (!fields.ok) return { kind: "skip", reason: fields.reason };
  if (fields.chatId === "") return { kind: "skip", reason: "missing_chat_id" };
  if (fields.senderType !== "user") return { kind: "skip", reason: "not_a_user" };
  const direct = str(item.chat_type) === "p2p";
  const partner = obj(item.chat_partner);
  const name = str(item.chat_name) || (direct ? str(partner.name) : "");
  // 本人在单聊里发的：label 用对方名字（没有就留空，宿主不覆盖已有 label），绝不用本人名字。
  const label = direct
    ? name !== "" ? `${name}（飞书单聊）` : fields.isSelf ? "" : `${fields.senderName}（飞书单聊）`
    : name !== "" ? `飞书群「${name}」` : `飞书群 …${fields.chatId.slice(-6)}`;
  return {
    kind: "event",
    line: {
      type: "event",
      id: fields.id,
      occurred_at: fields.occurredAt,
      chat: { key: fields.chatId, type: direct ? "direct" : "group", label },
      thread_key: fields.threadKey,
      sender: { key: fields.senderKey, name: fields.senderName },
      is_self: fields.isSelf,
      text: fields.text,
      reply_target: { chat_id: fields.chatId },
      hints: { ...evidence(item, fields.isSelf, direct), mentions_self: mentionsSelf },
      url: null
    }
  };
}

/**
 * 一轮里几次搜索的结果 → 去重后的事件行，按时间从早到晚。先用全部结果更新单聊分类账（会改 `book`），再映射。
 * 同一条消息可能同时出现在 at-me 和 all-group：只输出一次，任一次来自 at-me 就标 mentions_self。
 */
export function mapSearchRuns(
  runs: { data: unknown; mentionsSelf: boolean }[], identity: Identity, book: ChatBook
): { lines: EventLine[]; skipped: Record<string, number> } {
  learnDirectChats(runs.flatMap((run) => messagesOf(run.data)), identity, book);
  const byId = new Map<string, EventLine>();
  const skipped: Record<string, number> = {};
  for (const run of runs) {
    for (const item of messagesOf(run.data)) {
      const result = mapSearchItem(item, identity, run.mentionsSelf, book);
      if (result.kind === "skip") {
        skipped[result.reason] = (skipped[result.reason] ?? 0) + 1;
        continue;
      }
      const existing = byId.get(result.line.id);
      if (existing) {
        if (run.mentionsSelf) existing.hints.mentions_self = true;
        continue;
      }
      byId.set(result.line.id, result.line);
    }
  }
  const lines = [...byId.values()].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at) || a.id.localeCompare(b.id));
  return { lines, skipped };
}

/** 设置 → 每轮要跑的搜索（每种范围一次，指定群合成一次）。 */
export function searchRuns(kinds: string[], groups: string[], start: Date, end: Date): { args: string[]; mentionsSelf: boolean }[] {
  const common = ["--query=", `--start=${localIso(start)}`, `--end=${localIso(end)}`, "--page-size=50", "--page-limit=5", "--no-reactions", "--format=json", "--as=user"];
  const runs: { args: string[]; mentionsSelf: boolean }[] = [];
  for (const kind of [...new Set(kinds)]) {
    if (kind === "all-direct") runs.push({ args: ["--chat-type=p2p"], mentionsSelf: false });
    else if (kind === "at-me") runs.push({ args: ["--chat-type=group", "--is-at-me"], mentionsSelf: true });
    else if (kind === "all-group") runs.push({ args: ["--chat-type=group"], mentionsSelf: false });
    else throw new Error(`unknown kind: ${kind}`);
  }
  const chats = [...new Set(groups)].map((id) => safeId(id, "oc_", "group id"));
  if (chats.length > 0) runs.push({ args: [`--chat-id=${chats.join(",")}`], mentionsSelf: false });
  return runs.map((run) => ({ args: ["im", "+messages-search", ...run.args, ...common], mentionsSelf: run.mentionsSelf }));
}

/** 本轮的时间窗：从游标往前多拉 OVERLAP_MS，最多往回 MAX_CATCHUP_MS；没有游标时只拉最近一个间隔。 */
export function pollWindow(cursor: string | undefined, now: Date, intervalMs: number): { start: Date; end: Date } {
  const parsed = Date.parse((cursor ?? "").trim());
  const since = Number.isNaN(parsed) ? now.getTime() - intervalMs : parsed;
  const start = Math.max(since - OVERLAP_MS, now.getTime() - MAX_CATCHUP_MS);
  return { start: new Date(Math.min(start, now.getTime())), end: now };
}

// ── history ──

/** TD-2 6.1 的 history 请求。 */
export type HistoryRequest = {
  chat: { key: string; type: string; label?: string };
  reply_target: Json | null;
  start: string;
  end: string;
  limit: number;
  watch_account?: string;
};
export function completeHistory(data: Json, lines: EventLine[], request: HistoryRequest): boolean {
  const raw = messagesOf(data);
  return data.has_more === false && raw.length === lines.length && raw.length < Math.min(request.limit, HISTORY_PAGE_MAX) &&
    raw.every(one => str(obj(one.message ?? one).chat_id) === request.chat.key);
}

function isoArg(value: unknown, field: string): Date {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(parsed)) throw new Error(`invalid ${field}: ${String(value)}`);
  return new Date(parsed);
}

/**
 * history 请求 → `im +chat-messages-list --as=user` 参数。会话就是 `chat.key`（飞书单聊也有 chat_id）。
 * 读出的时间只精确到分钟：结束时间往后放一分钟，免得同一分钟里更早的话被漏掉（多出来的由宿主去重）。
 * 单页上限 50：limit 超过 50 时只读最近 50 条（待 P9 实测确认能否翻页）。
 */
export function historyArgs(request: HistoryRequest): string[] {
  const chat = obj(request.chat);
  const chatId = safeId(str(chat.key) || str(obj(request.reply_target).chat_id), "oc_", "chat key");
  const start = isoArg(request.start, "start");
  const end = isoArg(request.end, "end");
  if (start.getTime() > end.getTime()) throw new Error("start must not be after end");
  const limit = request.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > HISTORY_LIMIT_MAX) throw new Error(`invalid limit: ${String(limit)}`);
  return [
    "im", "+chat-messages-list", `--chat-id=${chatId}`,
    `--start=${localIso(start)}`, `--end=${localIso(new Date(end.getTime() + 60_000))}`,
    "--order=desc", `--page-size=${Math.min(limit, HISTORY_PAGE_MAX)}`, "--no-reactions", "--format=json", "--as=user"
  ];
}

/**
 * `+chat-messages-list` 的结果 → 5.1 事件行（包含本人发的；机器人发的也留着当上下文，`hints.sender_type` 标出）。
 * 会话取请求里的，删除的、空的、缺 id / 发送方 / 时间的跳过。最多 limit 条，按时间从早到晚。
 */
export function mapHistory(data: unknown, request: HistoryRequest, selfIds: readonly string[]): EventLine[] {
  const chatType: ChatType = request.chat.type === "direct" ? "direct" : "group";
  const lines: EventLine[] = [];
  for (const item of messagesOf(data)) {
    const fields = messageFields(item, selfIds);
    if (!fields.ok) continue;
    const hints = evidence(item, fields.isSelf, chatType === "direct");
    if (fields.senderType !== "" && fields.senderType !== "user") hints.sender_type = fields.senderType;
    lines.push({
      type: "event",
      id: fields.id,
      occurred_at: fields.occurredAt,
      chat: { key: request.chat.key, type: chatType, label: str(request.chat.label) },
      thread_key: fields.threadKey,
      sender: { key: fields.senderKey, name: fields.senderName },
      is_self: fields.isSelf,
      text: fields.text,
      reply_target: { chat_id: request.chat.key },
      hints,
      url: null
    });
  }
  lines.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.id.localeCompare(a.id));
  return lines.slice(0, request.limit).reverse();
}

// ── send ──

/** TD-2 6.2 的 send 请求。 */
export type SendRequest = { idempotency_key: string; reply_target: unknown; text: string; quote_ref?: string };

/** 飞书幂等键 ≤ 50 字符：短的、字符安全的原样用，否则取稳定的哈希（同一个键永远得到同一个值）。 */
export function larkIdempotencyKey(key: string): string {
  if (key.length <= IDEMPOTENCY_MAX && /^[A-Za-z0-9][A-Za-z0-9_:.-]*$/.test(key)) return key;
  return `xw-${createHash("sha256").update(key).digest("hex").slice(0, IDEMPOTENCY_MAX - 3)}`;
}

/**
 * send 请求 → `im +messages-send --as=user` 参数，发回原会话。正文不进命令行：`--text=-` 从 stdin 读
 * （lark-cli 还会把 @ 开头的值当文件路径读）。幂等键交给飞书，重试不会重复投递（飞书一小时内去重）。
 * `quote_ref` 暂不使用。
 */
export function sendArgs(request: SendRequest, options: { sendAsUser: boolean }): string[] {
  if (!options.sendAsUser) throw new Error("没有打开「允许以你本人名义发送」");
  const key = str(request.idempotency_key);
  if (key === "") throw new Error("missing idempotency_key");
  const text = typeof request.text === "string" ? request.text : "";
  if (text.trim() === "") throw new Error("message is empty");
  if ([...text].length > SEND_TEXT_MAX) throw new Error(`message exceeds ${SEND_TEXT_MAX} characters`);
  const chatId = safeId(str(obj(request.reply_target).chat_id), "oc_", "reply_target.chat_id");
  return ["im", "+messages-send", `--chat-id=${chatId}`, "--as=user", "--text=-", `--idempotency-key=${larkIdempotencyKey(key)}`, "--format=json"];
}

/** `+messages-send` 输出里的消息 id（回执的 provider_message_ref）；找不到返回空串。 */
export function sendReceiptRef(stdout: string): string {
  try {
    const data = envelopeData(stdout);
    return safeId(str(data.message_id) || str(obj(data.message).message_id), "om_", "message_id");
  } catch {
    return "";
  }
}

/**
 * lark-cli 退出码 → TD-2 6.2 退出码。lark-cli：1 接口明确拒绝、2 参数不对、3 没授权 → 没发出去（1）；
 * 4 网络、5 内部错误可能已经发出去了 → 结果未知（3）。被信号终止也是结果未知。
 */
export function sendExitCode(larkCode: number, signaled: boolean): 0 | 1 | 3 {
  if (signaled) return 3;
  if (larkCode === 0) return 0;
  return [1, 2, 3].includes(larkCode) ? 1 : 3;
}

// ── 身份 ──

/** `lark-cli auth status --json` → 当前登录的本人 open_id。 */
export function selfOpenIdFromStatus(stdout: string): string {
  try {
    return str(obj(obj(obj(JSON.parse(stdout)).identities).user).openId);
  } catch {
    return "";
  }
}

/** `lark-cli api GET /open-apis/bot/v3/info --as=bot` → 机器人 open_id（lark-cli 的应用没开机器人时为空）。 */
export function botOpenIdFromInfo(stdout: string): string {
  try {
    const root = obj(JSON.parse(stdout));
    const data = obj(root.data);
    return str(data.open_id) || str(obj(data.bot).open_id) || str(obj(root.bot).open_id);
  } catch {
    return "";
  }
}
