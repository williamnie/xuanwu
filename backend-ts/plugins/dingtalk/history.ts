/**
 * 钉钉插件 history（TD-2 6.1）：stdin 一行 `{chat, reply_target, start, end, limit}` →
 * `dws chat +chat-messages`（以用户本人身份读这个会话），每条消息按 5.1 事件行写到 stdout，包含本人发的。
 * 退出码：0 成功；非 0 失败（宿主退回只用本地记录）。
 */
import { dwsErrorSummary, historyArgs, mapHistory, settingList, type HistoryRequest } from "./map.ts";
import { currentWatchAccount, watchProfile } from "./watchAccount.ts";

const input = (await new Response(Bun.stdin.stream()).text()).trim();
let request: HistoryRequest;
let args: string[];
try {
  request = JSON.parse(input.split("\n")[0] ?? "") as HistoryRequest;
  const blocked = settingList(process.env.DWS_BLOCKED_CHATS);
  if (blocked.includes(request.chat.key) || blocked.includes(request.chat.label ?? "")) {
    if (request.require_complete) throw new Error("history blocked for this chat");
    process.exit(0);
  }
  args = historyArgs(request);
} catch (caught) {
  process.stderr.write(`dingtalk history: ${caught instanceof Error ? caught.message : String(caught)}\n`);
  process.exit(2);
}
const account = request.watch_account;
if (account && (!watchProfile.test(account) || account !== await currentWatchAccount())) process.exit(1);
const proc = Bun.spawn(["dws", ...(account ? ["--profile", account] : []), ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
if (code !== 0) {
  // dws 出错时常把多行 JSON 写到 stdout；宿主只留最后一行（往往只是 "}"），所以先压成一行可读的原因。
  process.stderr.write(`${dwsErrorSummary(stderr, stdout, code)}\n`);
  process.exit(1);
}
if (account && account !== await currentWatchAccount()) process.exit(1);
let output: unknown;
try {
  output = JSON.parse(stdout);
} catch {
  process.stderr.write(`dingtalk history: dws 输出不是 JSON：${stdout.slice(0, 200)}\n`);
  process.exit(1);
}
const selfId = (process.env.DWS_SELF_ID ?? "").trim();
const lines = mapHistory(output, request, selfId === "" ? [] : [selfId]);
if (request.require_complete) {
  const page = output as { complete?: boolean; hasMore?: boolean; messages?: unknown[]; failedCount?: number };
  if (!page || page.complete !== true || page.hasMore !== false || page.failedCount !== 0 ||
      !Array.isArray(page.messages) || page.messages.length >= request.limit ||
      lines.length !== page.messages.filter(item => !(item && typeof item === "object" &&
        (("recalled" in item && item.recalled === true) || ("isRecalled" in item && item.isRecalled === true)))).length ||
      page.messages.some(item => !item || typeof item !== "object" || !("conversationId" in item) || item.conversationId !== request.chat.key)) {
    process.stderr.write("dingtalk history: incomplete result window\n");
    process.exit(1);
  }
}
for (const line of lines) process.stdout.write(`${JSON.stringify(line)}\n`);
if (request.require_complete) process.stdout.write('{"type":"history_complete"}\n');
