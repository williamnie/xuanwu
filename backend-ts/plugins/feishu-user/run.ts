/**
 * 飞书（本人）来源插件（poll，TD-2 第 11 节）：每次运行用 `im +messages-search --as user` 拉一段时间里的新消息，
 * 按 5.1 事件行写到 stdout，最后写游标（本次窗口的结束时间）后退出。飞书不给个人推送，只能定时拉。
 *
 * 环境变量（宿主按设置传入）：FEISHU_KINDS、FEISHU_GROUPS、FEISHU_BOT_CHATS（JSON 数组）、FEISHU_SELF_OPEN_ID、
 * XUANWU_CURSOR（上次游标）。时间窗从游标往前多拉 5 分钟（搜索索引有延迟），重复的消息由宿主按 id 去重。
 * 任一次搜索失败就以 1 退出：已输出的事件照样入库，游标不前进。
 *
 * 单聊分类账（哪些单聊确认是真人、哪些是机器人，见 map.ts `ChatBook`）存在
 * `~/.config/xuanwu-feishu-user/chats.json`（0600）；读不出就当空账（只会少收单聊，不会把机器人单聊收进来）。
 * FEISHU_STATE_DIR 只供测试指向临时目录，不是插件设置。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { lark } from "./lark.ts";
import {
  botOpenIdFromInfo, emptyChatBook, envelopeData, mapSearchRuns, parseChatBook, pollWindow, searchRuns, selfOpenIdFromStatus,
  serializeChatBook, settingList, type ChatBook
} from "./map.ts";

/** 与 manifest 的 interval_ms 一致：首次运行只拉最近这么久。 */
const INTERVAL_MS = 60_000;

function fail(code: number, message: string): never {
  process.stderr.write(`feishu-user: ${message}\n`);
  process.exit(code);
}

let runs: ReturnType<typeof searchRuns>;
let botChats: string[];
const span = pollWindow(process.env.XUANWU_CURSOR, new Date(), INTERVAL_MS);
try {
  runs = searchRuns(settingList(process.env.FEISHU_KINDS ?? '["at-me","all-direct","all-group"]'), settingList(process.env.FEISHU_GROUPS), span.start, span.end);
  botChats = settingList(process.env.FEISHU_BOT_CHATS);
} catch (caught) {
  fail(2, caught instanceof Error ? caught.message : String(caught));
}
if (runs.length === 0) fail(2, "没有选择读哪些消息");

const verified = process.env.XUANWU_CORE_WATCH === "1";
const active = verified ? selfOpenIdFromStatus((await lark(["auth", "status", "--json"])).stdout) : "";
let selfId = (process.env.FEISHU_SELF_OPEN_ID ?? "").trim();
if (selfId === "") selfId = verified ? active : selfOpenIdFromStatus((await lark(["auth", "status", "--json"])).stdout);
if (selfId === "") fail(1, "不知道你本人的 open_id：lark-cli 还没以你本人身份登录，或在设置里填「你的 open_id」");
const bot = botOpenIdFromInfo((await lark(["api", "GET", "/open-apis/bot/v3/info", "--as=bot", "--format=json"])).stdout);
const identity = { selfIds: [selfId], botChats, botOpenIds: bot === "" ? [] : [bot] };

const stateDir = process.env.FEISHU_STATE_DIR || join(process.env.HOME || homedir(), ".config", "xuanwu-feishu-user");
const bookPath = join(stateDir, "chats.json");

function loadBook(): ChatBook {
  if (!existsSync(bookPath)) return emptyChatBook();
  try {
    return parseChatBook(JSON.parse(readFileSync(bookPath, "utf8")));
  } catch {
    process.stderr.write("feishu-user: 单聊分类账读不出，按空账处理\n");
    return emptyChatBook();
  }
}

function saveBook(book: ChatBook): void {
  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const tmp = `${bookPath}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(serializeChatBook(book))}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, bookPath);
  } catch (caught) {
    process.stderr.write(`feishu-user: 单聊分类账写不进去：${caught instanceof Error ? caught.message : String(caught)}\n`);
  }
}

const results: { data: unknown; mentionsSelf: boolean }[] = [];
for (const run of runs) {
  const result = await lark(run.args);
  if (result.code !== 0) fail(1, `读消息失败（exit ${result.code}）：${(result.stderr || result.stdout).trim().slice(0, 500)}`);
  try {
    results.push({ data: envelopeData(result.stdout), mentionsSelf: run.mentionsSelf });
  } catch (caught) {
    fail(1, caught instanceof Error ? caught.message : String(caught));
  }
}
const book = loadBook();
const { lines, skipped } = mapSearchRuns(results, identity, book);
saveBook(book);
const account = active && selfId === active && active === selfOpenIdFromStatus((await lark(["auth", "status", "--json"])).stdout) ? active : undefined;
for (const line of lines) {
  if (account) line.hints.watch_account = account;
  process.stdout.write(`${JSON.stringify(line)}\n`);
}
for (const reason of ["missing_chat_id", "missing_sender", "invalid_time", "unconfirmed_direct"]) {
  if (skipped[reason]) process.stderr.write(`feishu-user: 丢弃 ${skipped[reason]} 条消息（${reason}）\n`);
}
process.stdout.write(`${JSON.stringify({ type: "cursor", cursor: span.end.toISOString(), ...(account ? { watch_account: account } : {}) })}\n`);
