/**
 * 钉钉来源插件（stream，TD-2 第 11 节）：起 `dws event +listen-im`，把每条消息转成 TD-2 5.1 事件行写到 stdout。
 *
 * 环境变量（宿主按设置传入）：DWS_KINDS（JSON 数组）、DWS_GROUPS（JSON 数组）、DWS_SELF_ID。
 *
 * 退出要干净：dws 在 SIGTERM 或 stdin 关闭时会去服务端取消订阅，kill -9 会留下脏订阅（下次报
 * "subscription already exists"、重复推送）。所以收到 SIGTERM / stdin 关闭时，关掉每个 dws 的 stdin、
 * 发 SIGTERM，等它们都退出了自己再退。任何一个 dws 意外退出，就整体退出，交给宿主退避重启。
 */
import { GROUP_FALLBACK_PREFIX, groupInfoArgs, groupTitleFromInfo, listenSubscriptions, mapEvent, PeerBook, settingList, type Subscription } from "./map.ts";

function fail(message: string): never {
  process.stderr.write(`dingtalk: ${message}\n`);
  process.exit(2);
}

let subscriptions: Subscription[];
try {
  subscriptions = listenSubscriptions(settingList(process.env.DWS_KINDS ?? '["at-me","all-direct"]'), settingList(process.env.DWS_GROUPS));
} catch (caught) {
  fail(caught instanceof Error ? caught.message : String(caught));
}
if (subscriptions.length === 0) fail("没有选择监听范围");
const selfId = (process.env.DWS_SELF_ID ?? "").trim();
if (selfId === "") process.stderr.write("dingtalk: DWS_SELF_ID 未设置，本人消息只能靠宿主校验\n");
const selfIds = selfId === "" ? [] : [selfId];
const peers = new PeerBook();

// 事件里常常不带群名：每个群第一次出现时用 dws 查一次，查到后后续消息用真名（personal-agent-experience 10.3）。
// 查询不阻塞事件输出；失败的群不再重试，免得每条消息都起一次 dws。
const groupTitles = new Map<string, string>();
function lookupGroupTitle(conversationId: string): void {
  if (groupTitles.has(conversationId)) return;
  groupTitles.set(conversationId, "");
  let args: string[];
  try { args = groupInfoArgs(conversationId); } catch { return; }
  void (async () => {
    try {
      const proc = Bun.spawn(["dws", ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
      const timer = setTimeout(() => proc.kill(), 15_000);
      const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
      clearTimeout(timer);
      if (code === 0) groupTitles.set(conversationId, groupTitleFromInfo(JSON.parse(stdout)));
    } catch {
      // 查不到就继续用占位名
    }
  })();
}

let shuttingDown = false;
const children = subscriptions.map((subscription) =>
  // 不加 -f：+listen-im 默认就是扁平 NDJSON。stdin 保持打开，dws 把 stdin EOF 当成退出信号。
  Bun.spawn(["dws", "event", "+listen-im", ...subscription.args], { stdin: "pipe", stdout: "pipe", stderr: "pipe" })
);

function handleLine(line: string, subscription: Subscription): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    process.stderr.write(`dingtalk: 跳过无法解析的一行：${line.slice(0, 200)}\n`);
    return;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
  const result = mapEvent(parsed as Record<string, unknown>, subscription, selfIds, peers);
  if (result.kind === "event") {
    const chat = result.line.chat;
    if (chat.type === "group" && chat.label.startsWith(GROUP_FALLBACK_PREFIX)) {
      const title = groupTitles.get(chat.key);
      if (title) chat.label = title;
      else lookupGroupTitle(chat.key);
    }
    process.stdout.write(`${JSON.stringify(result.line)}\n`);
  }
  else if (result.reason === "missing_conversation_id" || result.reason === "missing_sender" || result.reason === "invalid_time") {
    process.stderr.write(`dingtalk: 丢弃一条消息（${result.reason}）\n`);
  }
}

async function pumpStdout(child: (typeof children)[number], subscription: Subscription): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of child.stdout) {
    buffer += decoder.decode(chunk, { stream: true });
    let index: number;
    while ((index = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line !== "") handleLine(line, subscription);
    }
  }
  if (buffer.trim() !== "") handleLine(buffer.trim(), subscription);
}

async function pumpStderr(child: (typeof children)[number], label: string): Promise<void> {
  const decoder = new TextDecoder();
  for await (const chunk of child.stderr) process.stderr.write(`[${label}] ${decoder.decode(chunk, { stream: true })}`);
}

async function shutdown(code: number): Promise<never> {
  if (!shuttingDown) {
    shuttingDown = true;
    for (const child of children) {
      try {
        child.stdin.end();
      } catch {
        // 已关闭
      }
      child.kill("SIGTERM");
    }
  }
  await Promise.all(children.map((child) => child.exited));
  process.exit(code);
}

process.on("SIGTERM", () => void shutdown(0));
process.on("SIGINT", () => void shutdown(0));
// 宿主停插件时先关我们的 stdin。
void (async () => {
  for await (const _ of Bun.stdin.stream()) {
    // 不读内容，只等 EOF
  }
  await shutdown(0);
})();

children.forEach((child, index) => {
  const subscription = subscriptions[index]!;
  const label = subscription.args.join(" ");
  void pumpStdout(child, subscription);
  void pumpStderr(child, label);
  void child.exited.then((code) => {
    if (shuttingDown) return;
    process.stderr.write(`dingtalk: dws (${label}) 意外退出，exit ${code}\n`);
    void shutdown(1);
  });
});
