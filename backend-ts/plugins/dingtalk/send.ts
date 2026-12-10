/**
 * 钉钉插件 send（TD-2 6.2）：stdin 一行 `{idempotency_key, reply_target, text, quote_ref}` →
 * `dws chat message send`（以用户本人身份发），成功时 stdout 最后一行写 receipt。
 *
 * 退出码：0 已发出；3 结果未知（dws 被信号杀死，可能已发出）；其他 = 没发出去
 * （请求不合法、dws 起不来、dws 非 0 退出；幂等键交给 dws，宿主按原键重试不会重复投递）。
 */
import { sendArgs, sendReceiptRef, type SendRequest } from "./map.ts";

const input = (await new Response(Bun.stdin.stream()).text()).trim();
let args: string[];
try {
  args = sendArgs(JSON.parse(input.split("\n")[0] ?? "") as SendRequest);
} catch (caught) {
  process.stderr.write(`dingtalk send: ${caught instanceof Error ? caught.message : String(caught)}\n`);
  process.exit(2);
}
let proc: ReturnType<typeof Bun.spawn<"ignore", "pipe", "pipe">>;
try {
  proc = Bun.spawn(["dws", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
} catch (caught) {
  process.stderr.write(`dingtalk send: 无法启动 dws：${caught instanceof Error ? caught.message : String(caught)}\n`);
  process.exit(1);
}
const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
process.stderr.write(stderr);
const reaction = args[1] === "+messages-add-emoji";
if (code === 0) {
  if (reaction) {
    let success = false;
    try { success = JSON.parse(stdout).success === true; } catch { /* 回执不明确 */ }
    if (!success) {
      process.stderr.write("dingtalk: 表情回应没有成功回执\n");
      process.exit(3);
    }
  }
  process.stdout.write(`${JSON.stringify({ type: "receipt", provider_message_ref: reaction ? "" : sendReceiptRef(stdout) })}\n`);
  process.exit(0);
}
if (proc.signalCode !== null) {
  process.stderr.write(`dingtalk send: dws 被信号 ${proc.signalCode} 终止，结果未知\n`);
  process.exit(3);
}
process.stderr.write(stdout);
// reaction 没有服务端幂等键；网络错误也可能发生在写入之后。
process.exit(reaction ? 3 : 1);
