/**
 * 飞书（本人）来源插件（poll，TD-2 第 11 节）：每次运行用 `im +messages-search --as user` 拉一段时间里的新消息，
 * 按 5.1 事件行写到 stdout，最后写游标（本次窗口的结束时间）后退出。飞书不给个人推送，只能定时拉。
 *
 * 环境变量（宿主按设置传入）：FEISHU_KINDS、FEISHU_GROUPS、FEISHU_BOT_CHATS（JSON 数组）、FEISHU_SELF_OPEN_ID、
 * XUANWU_CURSOR（上次游标）。时间窗从游标往前多拉 5 分钟（搜索索引有延迟），重复的消息由宿主按 id 去重。
 * 任一次搜索失败就以 1 退出：已输出的事件照样入库，游标不前进。
 */
import { lark } from "./lark.ts";
import { botOpenIdFromInfo, envelopeData, mapSearchRuns, pollWindow, searchRuns, selfOpenIdFromStatus, settingList } from "./map.ts";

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
  runs = searchRuns(settingList(process.env.FEISHU_KINDS ?? '["at-me","all-direct"]'), settingList(process.env.FEISHU_GROUPS), span.start, span.end);
  botChats = settingList(process.env.FEISHU_BOT_CHATS);
} catch (caught) {
  fail(2, caught instanceof Error ? caught.message : String(caught));
}
if (runs.length === 0) fail(2, "没有选择读哪些消息");

let selfId = (process.env.FEISHU_SELF_OPEN_ID ?? "").trim();
if (selfId === "") selfId = selfOpenIdFromStatus((await lark(["auth", "status", "--json"])).stdout);
if (selfId === "") fail(1, "不知道你本人的 open_id：lark-cli 还没以你本人身份登录，或在设置里填「你的 open_id」");
const bot = botOpenIdFromInfo((await lark(["api", "GET", "/open-apis/bot/v3/info", "--as=bot", "--format=json"])).stdout);
const identity = { selfIds: [selfId], botChats, botOpenIds: bot === "" ? [] : [bot] };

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
const { lines, skipped } = mapSearchRuns(results, identity);
for (const line of lines) process.stdout.write(`${JSON.stringify(line)}\n`);
for (const reason of ["missing_chat_id", "missing_sender", "invalid_time"]) {
  if (skipped[reason]) process.stderr.write(`feishu-user: 丢弃 ${skipped[reason]} 条消息（${reason}）\n`);
}
process.stdout.write(`${JSON.stringify({ type: "cursor", cursor: span.end.toISOString() })}\n`);
