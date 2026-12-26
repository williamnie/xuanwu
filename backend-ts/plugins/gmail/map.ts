/**
 * Gmail 来源插件的纯函数部分（TD-2 第 11 节）：Gmail API 的邮件 ↔ TD-2 5.1 标准事件、回信的 RFC 2822 原文。
 * 移植自朱雀 `plugins/gmail/lib.ts`，按玄武合同修改：
 *
 * - `chat.key` = Gmail `threadId`（`chat.type = email_thread`）：同一线程的往来邮件归到一个会话，
 *   朱雀按发件人地址积累（`from:<地址>`）的做法去掉。缺 threadId 的邮件丢弃，绝不退回用发件人。
 * - `is_self` 按发件人是否为本人地址（登录账号地址 + 设置里的别名，均小写比较）；带 `SENT` 标签的也算本人
 *   （用别名或 send-as 发出时 From 可能不在列表里）。
 * - 本人发出的邮件，回复目标取收件人里第一个不是本人的地址；没有就不给回复目标。
 * - 去掉朱雀的「联系我」/ `owner` / 【朱雀】前缀逻辑（TD-6 再定）。草稿、垃圾邮件、已删除的不输出。
 */

type Json = Record<string, unknown>;

export const SEND_TEXT_MAX = 2000;
/** 正文上限：与宿主 5.2 的 8000 字一致，超出由插件截断并在 hints 标出。 */
export const TEXT_MAX = 8000;
const SUBJECT_MAX = 500;
const SKIP_LABELS = ["DRAFT", "SPAM", "TRASH"];

export type GmailMessage = {
  id?: string;
  threadId?: string;
  internalDate?: string;
  labelIds?: string[];
  payload?: Part;
};

export type Part = {
  filename?: string;
  mimeType?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: Part[];
};

export type ReplyTarget = { threadId: string; messageId: string; subject: string; to: string };

/** TD-2 5.1 的事件行。 */
export type EventLine = {
  type: "event";
  id: string;
  occurred_at: string;
  chat: { key: string; type: "email_thread"; label: string };
  thread_key: string;
  sender: { key: string; name: string };
  is_self: boolean;
  text: string;
  reply_target: ReplyTarget | null;
  hints: Json;
  url: string;
};

export type MapResult = { kind: "event"; line: EventLine } | { kind: "skip"; reason: string };

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** 宿主把 `list` 设置编码为 JSON 字符串数组；手工运行时也接受逗号分隔。 */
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

/** 本人地址：登录账号 + 设置里的别名，小写、去重。 */
export function selfAddresses(accountEmail: string, aliases: readonly string[]): string[] {
  return [...new Set([accountEmail, ...aliases].map((item) => item.trim().toLowerCase()).filter(Boolean))];
}

export function header(message: GmailMessage, name: string): string {
  return message.payload?.headers?.find((item) => item.name.toLowerCase() === name.toLowerCase())?.value ?? "";
}

/** `"王经理" <wang@example.com>` → { name, address }（地址小写）。 */
export function parseAddress(value: string): { name: string; address: string } {
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(value);
  if (match !== null) return { name: match[1]!.trim(), address: match[2]!.trim().toLowerCase() };
  return { name: "", address: value.trim().toLowerCase() };
}

/** `To` / `Cc` 里的地址列表：按引号与尖括号外的逗号切分。 */
export function parseAddressList(value: string): { name: string; address: string }[] {
  const items: string[] = [];
  let current = "";
  let quoted = false;
  let angle = false;
  for (const char of value) {
    if (char === '"') quoted = !quoted;
    else if (char === "<" && !quoted) angle = true;
    else if (char === ">" && !quoted) angle = false;
    if (char === "," && !quoted && !angle) {
      items.push(current);
      current = "";
    } else current += char;
  }
  items.push(current);
  return items.map(parseAddress).filter((item) => item.address !== "");
}

function decode(data: string | undefined): string {
  return data === undefined ? "" : Buffer.from(data, "base64url").toString("utf8");
}

export function attached(part: Part): boolean {
  return !!part.filename || !!part.body?.attachmentId || !!part.headers?.some(h => h.name.toLowerCase() === "content-disposition" && /^attachment/i.test(h.value));
}

function findPart(part: Part | undefined, mime: string): Part | null {
  if (!part || attached(part)) return null;
  if (part.mimeType === mime && part.body?.data !== undefined) return part;
  for (const child of part.parts ?? []) {
    const found = findPart(child, mime);
    if (found !== null) return found;
  }
  return null;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 正文：优先 text/plain，否则 text/html 转文字。 */
export function bodyText(message: GmailMessage): string {
  const plain = findPart(message.payload, "text/plain");
  if (plain !== null) return decode(plain.body?.data).trim();
  const html = findPart(message.payload, "text/html");
  return html === null ? "" : htmlToText(decode(html.body?.data));
}

/** 线程标题：去掉 Re: / Fwd: / 回复： / 转发： 前缀，线程里每封邮件得到同一个 label。 */
export function threadSubject(subject: string): string {
  let current = subject.trim();
  for (;;) {
    const next = current.replace(/^(re|fw|fwd|aw|回复|答复|转发)\s*[:：]\s*/i, "");
    if (next === current) return current;
    current = next;
  }
}

export function replySubject(subject: string): string {
  const trimmed = subject.trim();
  return /^re\s*:/i.test(trimmed) ? trimmed : `Re: ${trimmed}`;
}

function cut(text: string, max: number): { text: string; truncated: boolean } {
  const runes = [...text];
  return runes.length <= max ? { text, truncated: false } : { text: runes.slice(0, max).join(""), truncated: true };
}

/** 一封邮件 → 5.1 事件行。`selves` 是本人地址（小写）。 */
export function mapMessage(message: GmailMessage, selves: readonly string[]): MapResult {
  const id = str(message.id);
  if (id === "") return { kind: "skip", reason: "missing_id" };
  const labels = Array.isArray(message.labelIds) ? message.labelIds.filter((label) => typeof label === "string") : [];
  const skipLabel = SKIP_LABELS.find((label) => labels.includes(label));
  if (skipLabel) return { kind: "skip", reason: skipLabel.toLowerCase() };
  const threadId = str(message.threadId);
  if (threadId === "") return { kind: "skip", reason: "missing_thread_id" };
  const millis = Number(str(message.internalDate));
  if (str(message.internalDate) === "" || !Number.isSafeInteger(millis) || millis <= 0) return { kind: "skip", reason: "invalid_time" };
  const from = parseAddress(header(message, "From"));
  if (from.address === "") return { kind: "skip", reason: "missing_sender" };

  const isSelf = selves.includes(from.address) || labels.includes("SENT");
  const subject = header(message, "Subject").trim();
  const topic = threadSubject(subject);
  let to = "";
  if (!isSelf) to = parseAddress(header(message, "Reply-To") || header(message, "From")).address;
  else {
    // 本人发出的：回复对象是收件人里第一个不是本人的；没有（比如发给自己）就不给回复目标。
    const recipients = [...parseAddressList(header(message, "To")), ...parseAddressList(header(message, "Cc"))];
    to = recipients.find((item) => !selves.includes(item.address))?.address ?? "";
  }
  const replyTarget: ReplyTarget | null = to === "" ? null : {
    threadId,
    messageId: header(message, "Message-ID").trim(),
    subject: [...subject].slice(0, SUBJECT_MAX).join(""),
    to
  };
  const body = cut(`${subject}\n\n${bodyText(message)}`.trim(), TEXT_MAX);
  const hints: Json = { labels };
  if (body.truncated) hints.truncated = true;
  return {
    kind: "event",
    line: {
      type: "event",
      id,
      occurred_at: new Date(millis).toISOString(),
      chat: { key: threadId, type: "email_thread", label: [...(topic || "（无主题）")].slice(0, 200).join("") },
      thread_key: "",
      sender: { key: from.address, name: from.name || from.address },
      is_self: isSelf,
      text: body.text,
      reply_target: replyTarget,
      hints,
      url: `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(threadId)}`
    }
  };
}

// ── 拉取 ──

/** Gmail 搜索的 `after:` 往前多留这么久（秒）：同一秒、索引延迟的邮件不漏，重复的由宿主按 id 去重。 */
export const OVERLAP_SEC = 300;
/** 首次运行只拉最近一天，免得一上来把整个邮箱灌进 Inbox。 */
export const FIRST_RUN_SEC = 86_400;

/** 游标（已读到的最新邮件时间，秒）→ 本轮的搜索语句。 */
export function pollQueries(cursor: string | undefined, nowMs: number, query: string, includeSent: boolean): { since: number; queries: string[] } {
  const parsed = Number((cursor ?? "").trim());
  const last = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : Math.floor(nowMs / 1000) - FIRST_RUN_SEC;
  const since = Math.max(0, last - OVERLAP_SEC);
  const base = query.trim() || "in:inbox -category:promotions -category:social";
  const queries = [`(${base}) after:${since}`];
  if (includeSent) queries.push(`in:sent after:${since}`);
  return { since, queries };
}

/** 新游标：本轮读到的最新邮件时间（秒），不早于旧游标。 */
export function nextCursor(previous: string | undefined, messages: readonly GmailMessage[]): string {
  const parsed = Number((previous ?? "").trim());
  let latest = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
  for (const message of messages) {
    const millis = Number(message.internalDate ?? "");
    if (Number.isSafeInteger(millis) && millis > 0) latest = Math.max(latest, Math.floor(millis / 1000));
  }
  return latest > 0 ? String(latest) : "";
}

// ── 发信 ──

/** TD-2 6.2 的 send 请求。 */
export type SendRequest = { idempotency_key: string; reply_target: unknown; text: string; quote_ref?: string };

export type SendPlan = { account?: string; cc?: string; key: string; threadId: string; to: string; subject: string; inReplyTo: string; text: string };

const ADDRESS = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/i;
function addresses(values: unknown): string {
  if (!Array.isArray(values) || !values.every(v => typeof v === "string" && ADDRESS.test(v))) throw new Error("收件人或抄送地址不对");
  return values.join(", ");
}

/** send 请求 → 回信计划：回到原线程、发给 reply_target.to，主题加 Re:。不合法抛错。 */
export function sendPlan(request: SendRequest): SendPlan {
  const key = str(request.idempotency_key);
  if (key === "") throw new Error("missing idempotency_key");
  const text = typeof request.text === "string" ? request.text : "";
  if (text.trim() === "") throw new Error("message is empty");
  if ([...text].length > SEND_TEXT_MAX) throw new Error(`message exceeds ${SEND_TEXT_MAX} characters`);
  const target = request.reply_target && typeof request.reply_target === "object" && !Array.isArray(request.reply_target) ? (request.reply_target as Json) : {};
  const threadId = str(target.threadId);
  const to = str(target.to).toLowerCase();
  if (threadId === "" || !ADDRESS.test(to)) throw new Error("unsupported reply_target");
  const extra = addresses(target.more ?? []), cc = addresses(target.cc ?? []);
  const account = str(target.account);
  return { key, threadId, to: extra ? `${to}, ${extra}` : to, ...(cc ? { cc } : {}), ...(account ? { account } : {}), subject: replySubject(clean(str(target.subject))), inReplyTo: str(target.messageId), text };
}

const clean = (value: string) => value.replace(/[\r\n]+/g, " ").trim();

function encodeHeader(value: string): string {
  return /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

/** 拼一封纯文本邮件（RFC 2822），返回 Gmail API 要的 base64url。头部去掉换行，防止注入。 */
export function buildRaw(mail: { from: string; to: string; cc?: string; subject: string; text: string; inReplyTo?: string }): string {
  const headers = [
    `From: ${clean(mail.from)}`,
    `To: ${clean(mail.to)}`,
    ...(mail.cc ? [`Cc: ${clean(mail.cc)}`] : []),
    `Subject: ${encodeHeader(clean(mail.subject))}`,
    ...(mail.inReplyTo ? [`In-Reply-To: ${clean(mail.inReplyTo)}`, `References: ${clean(mail.inReplyTo)}`] : []),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64"
  ];
  const body = Buffer.from(mail.text, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");
  return Buffer.from(`${headers.join("\r\n")}\r\n\r\n${body}\r\n`, "utf8").toString("base64url");
}
