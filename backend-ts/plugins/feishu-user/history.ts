/**
 * 飞书（本人）history（TD-2 6.1）：stdin 一行 `{chat, reply_target, start, end, limit}` →
 * `im +chat-messages-list --as user`，每条消息按 5.1 事件行写到 stdout，包含本人发的。
 * 退出码：0 成功；2 请求不合法；1 lark-cli 失败（宿主退回只用本地记录）。
 */
import { lark } from "./lark.ts";
import { envelopeData, historyArgs, mapHistory, selfOpenIdFromStatus, type HistoryRequest } from "./map.ts";

const input = (await new Response(Bun.stdin.stream()).text()).trim();
let request: HistoryRequest;
let args: string[];
try {
  request = JSON.parse(input.split("\n")[0] ?? "") as HistoryRequest;
  args = historyArgs(request);
} catch (caught) {
  process.stderr.write(`feishu-user history: ${caught instanceof Error ? caught.message : String(caught)}\n`);
  process.exit(2);
}
const result = await lark(args);
let data: Record<string, unknown>;
try {
  if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim().slice(0, 1000));
  data = envelopeData(result.stdout);
} catch (caught) {
  process.stderr.write(`feishu-user history: ${caught instanceof Error ? caught.message : String(caught)}\n`);
  process.exit(1);
}
let selfId = (process.env.FEISHU_SELF_OPEN_ID ?? "").trim();
if (selfId === "") selfId = selfOpenIdFromStatus((await lark(["auth", "status", "--json"])).stdout);
for (const line of mapHistory(data, request, selfId === "" ? [] : [selfId])) process.stdout.write(`${JSON.stringify(line)}\n`);
