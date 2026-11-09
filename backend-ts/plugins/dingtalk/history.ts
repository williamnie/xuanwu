/**
 * 钉钉插件 history（TD-2 6.1）：stdin 一行 `{chat, reply_target, start, end, limit}` →
 * `dws chat +chat-messages`（以用户本人身份读这个会话），每条消息按 5.1 事件行写到 stdout，包含本人发的。
 * 退出码：0 成功；非 0 失败（宿主退回只用本地记录）。
 */
import { dwsErrorSummary, historyArgs, mapHistory, settingList, type HistoryRequest } from "./map.ts";

const input = (await new Response(Bun.stdin.stream()).text()).trim();
let request: HistoryRequest;
let args: string[];
try {
  request = JSON.parse(input.split("\n")[0] ?? "") as HistoryRequest;
  const blocked = settingList(process.env.DWS_BLOCKED_CHATS);
  if (blocked.includes(request.chat.key) || blocked.includes(request.chat.label ?? "")) process.exit(0);
  args = historyArgs(request);
} catch (caught) {
  process.stderr.write(`dingtalk history: ${caught instanceof Error ? caught.message : String(caught)}\n`);
  process.exit(2);
}
const proc = Bun.spawn(["dws", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
if (code !== 0) {
  // dws 出错时常把多行 JSON 写到 stdout；宿主只留最后一行（往往只是 "}"），所以先压成一行可读的原因。
  process.stderr.write(`${dwsErrorSummary(stderr, stdout, code)}\n`);
  process.exit(1);
}
let output: unknown;
try {
  output = JSON.parse(stdout);
} catch {
  process.stderr.write(`dingtalk history: dws 输出不是 JSON：${stdout.slice(0, 200)}\n`);
  process.exit(1);
}
const selfId = (process.env.DWS_SELF_ID ?? "").trim();
for (const line of mapHistory(output, request, selfId === "" ? [] : [selfId])) process.stdout.write(`${JSON.stringify(line)}\n`);
