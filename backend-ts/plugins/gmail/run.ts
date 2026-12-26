/**
 * Gmail 来源插件（poll，TD-2 第 11 节）：拉上次之后的新邮件（GMAIL_QUERY）和你发出的邮件，按线程归会话，
 * 每封按 5.1 事件行写到 stdout（从旧到新），最后写游标（读到的最新邮件时间，秒）后退出。
 * 首次只拉最近一天。任何 API 失败以 1 退出：已输出的事件照样入库，游标不前进。
 */
import { mailEvent } from "./mail.ts";
import { accessToken, api } from "./gmail.ts";
import { mapMessage, nextCursor, pollQueries, selfAddresses, settingBool, settingList, type GmailMessage } from "./map.ts";

const core = process.env.XUANWU_GMAIL_CORE === "1";
// 新玄武连推广邮件也留底。不能只取最新的 200 封就越过还没读的那一页。
const MAX_MESSAGES = core ? Infinity : 200;

function fail(code: number, message: string): never {
  process.stderr.write(`gmail: ${message}\n`);
  process.exit(code);
}

try {
  const token = await accessToken();
  // 查登录与真正拉信是两个进程。中途换号，不能拿旧账号的游标读新账号。
  if (core && token.email !== process.env.XUANWU_GMAIL_ACCOUNT) fail(1, "账号已切换，下次重新拉取");
  const selves = selfAddresses(token.email, settingList(process.env.GMAIL_SELF_ADDRESSES));
  const cursor = process.env.XUANWU_CURSOR;
  const plan = pollQueries(cursor, Date.now(), process.env.GMAIL_QUERY ?? "", settingBool(process.env.GMAIL_INCLUDE_SENT, true));
  const ids = new Set<string>();
  for (const q of plan.queries) {
    let pageToken = "";
    let count = 0;
    do {
      const params = new URLSearchParams({ q, maxResults: "100", ...(pageToken ? { pageToken } : {}) });
      const page = await api<{ messages?: { id: string }[]; nextPageToken?: string }>(`/users/me/messages?${params}`, token);
      for (const item of page.messages ?? []) {
        if (count >= MAX_MESSAGES) break;
        count += 1;
        ids.add(item.id);
      }
      pageToken = page.nextPageToken ?? "";
    } while (pageToken !== "" && count < MAX_MESSAGES);
  }
  const messages: GmailMessage[] = [];
  for (const id of ids) messages.push(await api<GmailMessage>(`/users/me/messages/${encodeURIComponent(id)}?format=full`, token));
  messages.sort((a, b) => Number(a.internalDate ?? 0) - Number(b.internalDate ?? 0));
  for (const message of messages) {
    const result = core ? mailEvent(message, selves) : mapMessage(message, selves);
    if (result.kind === "event") process.stdout.write(`${JSON.stringify(result.line)}\n`);
    else if (result.reason === "missing_thread_id" || result.reason === "missing_sender" || result.reason === "invalid_time") {
      process.stderr.write(`gmail: 丢弃一封邮件（${result.reason}）\n`);
    }
  }
  const next = nextCursor(cursor, messages);
  if (next !== "") process.stdout.write(`${JSON.stringify({ type: "cursor", cursor: next })}\n`);
} catch (caught) {
  fail(1, caught instanceof Error ? caught.message : String(caught));
}
