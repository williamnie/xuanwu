/**
 * Gmail 来源插件（poll，TD-2 第 11 节）：拉上次之后的新邮件（GMAIL_QUERY）和你发出的邮件，按线程归会话，
 * 每封按 5.1 事件行写到 stdout（从旧到新），最后写游标（读到的最新邮件时间，秒）后退出。
 * 首次只拉最近一天。任何 API 失败以 1 退出：已输出的事件照样入库，游标不前进。
 */
import { mailEvent } from "./mail.ts";
import { accessToken, api, type Token } from "./gmail.ts";
import { mapMessage, nextCursor, OVERLAP_SEC, pollQueries, selfAddresses, settingBool, settingList, type GmailMessage } from "./map.ts";

const core = process.env.XUANWU_GMAIL_CORE === "1";
const MAX_MESSAGES = 200;
/** 新玄武连推广邮件也留底，一封都不能跳过。积压多了就从旧到新分几轮收，一轮要在宿主的 120 秒内收完。 */
const ROUND = 200, ROUND_MS = 40_000, AT_ONCE = 4;

function fail(code: number, message: string): never {
  process.stderr.write(`gmail: ${message}\n`);
  process.exit(code);
}

const timeOf = (message: GmailMessage) => Math.floor(Number(message.internalDate) / 1000) || 0;

/** 一句搜索里最旧的那一批。没收完的，upto 是收到了哪一秒，cursor 是下一轮从哪接着。 */
async function oldest(q: string, token: Token, previous: number): Promise<{ messages: GmailMessage[]; upto?: number; cursor?: number }> {
  const ids: string[] = [];
  let pageToken = "";
  do {
    const page = await api<{ messages?: { id: string }[]; nextPageToken?: string }>(`/users/me/messages?${new URLSearchParams({ q, maxResults: "500", ...(pageToken ? { pageToken } : {}) })}`, token);
    ids.push(...(page.messages ?? []).map(item => item.id));
    pageToken = page.nextPageToken ?? "";
  } while (pageToken);
  ids.reverse(); // 给的是新的在前
  const messages: GmailMessage[] = [], end = Date.now() + ROUND_MS;
  let first = Infinity, upto = 0;
  // 同一秒的没收全就不停，不然下一轮还是从这一秒开始，永远走不动。
  while (messages.length < ids.length && ((messages.length < ROUND && Date.now() < end) || upto <= first)) {
    const got = await Promise.all(ids.slice(messages.length, messages.length + AT_ONCE).map(id => api<GmailMessage>(`/users/me/messages/${encodeURIComponent(id)}?format=full`, token)));
    messages.push(...got);
    for (const message of got) { first = Math.min(first, timeOf(message)); upto = Math.max(upto, timeOf(message)); }
  }
  if (messages.length >= ids.length) return { messages };
  // 每轮都往回多看几分钟。这几分钟里的信太密，再看一遍就没有新的了，直接从收到的那一秒接着。
  const dense = messages.filter(message => timeOf(message) > upto - OVERLAP_SEC).length > messages.length / 2;
  return { messages, upto, cursor: dense || upto <= previous ? upto + OVERLAP_SEC - 1 : upto };
}

try {
  const token = await accessToken();
  // 查登录与真正拉信是两个进程。中途换号，不能拿旧账号的游标读新账号。
  if (core && token.email !== process.env.XUANWU_GMAIL_ACCOUNT) fail(1, "账号已切换，下次重新拉取");
  const selves = selfAddresses(token.email, settingList(process.env.GMAIL_SELF_ADDRESSES));
  const cursor = process.env.XUANWU_CURSOR;
  const plan = pollQueries(cursor, Date.now(), process.env.GMAIL_QUERY ?? "", settingBool(process.env.GMAIL_INCLUDE_SENT, true));
  const ids = new Set<string>();
  const messages: GmailMessage[] = [];
  let resume: number | undefined;
  if (core) {
    const rounds: Awaited<ReturnType<typeof oldest>>[] = [];
    for (const q of plan.queries) rounds.push(await oldest(q, token, Number(cursor) || 0));
    // 收件和已发送谁慢就等谁：比它新的这一轮先不交，下一轮再读到。
    const behind = rounds.filter(round => round.upto !== undefined), upto = Math.min(...behind.map(round => round.upto!));
    if (behind.length) resume = Math.min(...behind.map(round => round.cursor!));
    for (const message of rounds.flatMap(round => round.messages)) {
      if (!message.id || ids.has(message.id) || timeOf(message) > upto) continue;
      ids.add(message.id);
      messages.push(message);
    }
  } else for (const q of plan.queries) {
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
  if (!core) for (const id of ids) messages.push(await api<GmailMessage>(`/users/me/messages/${encodeURIComponent(id)}?format=full`, token));
  messages.sort((a, b) => Number(a.internalDate ?? 0) - Number(b.internalDate ?? 0));
  for (const message of messages) {
    const result = core ? mailEvent(message, selves) : mapMessage(message, selves);
    if (result.kind === "event") process.stdout.write(`${JSON.stringify(result.line)}\n`);
    else if (result.reason === "missing_thread_id" || result.reason === "missing_sender" || result.reason === "invalid_time") {
      process.stderr.write(`gmail: 丢弃一封邮件（${result.reason}）\n`);
    }
  }
  const next = resume === undefined ? nextCursor(cursor, messages) : String(resume);
  if (next !== "") process.stdout.write(`${JSON.stringify({ type: "cursor", cursor: next })}\n`);
} catch (caught) {
  fail(1, caught instanceof Error ? caught.message : String(caught));
}
