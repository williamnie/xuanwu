/**
 * 钉钉插件 send（TD-2 6.2）：stdin 一行 `{idempotency_key, reply_target, text, quote_ref}` →
 * `dws chat message send`（以用户本人身份发），成功时 stdout 最后一行写 receipt。
 *
 * 退出码：0 已发出；3 结果未知（dws 被信号杀死，可能已发出）；其他 = 没发出去
 * （请求不合法、dws 起不来、dws 非 0 退出；幂等键交给 dws，宿主按原键重试不会重复投递）。
 * 表情回应没有幂等键：钉钉明确答复了失败（参数不对、没权限、消息不存在）算没发出去，可以重试；
 * 拿不到钉钉的答复（网络错误、超时）才算结果未知。
 */
import { currentWatchAccount, watchProfile } from "./watchAccount.ts";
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
  const account = process.env.XUANWU_SEND_ACCOUNT;
  if (account && (!watchProfile.test(account) || await currentWatchAccount() !== account)) throw Error("钉钉账号已经变化");
  proc = Bun.spawn(["dws", ...(account ? ["--profile", account] : []), ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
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
      process.exit(dingtalkAnswered(stdout, stderr) ? 1 : 3);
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
// reaction 没有服务端幂等键；网络错误也可能发生在写入之后，只有钉钉明确答复了失败才算没发出去。
process.exit(reaction && !dingtalkAnswered(stdout, stderr) ? 3 : 1);

/** dws 输出里有钉钉接口的明确答复（success:false，或带错误码 / 错误信息的 JSON）：请求到了服务端并被拒绝。 */
function dingtalkAnswered(...outputs: string[]): boolean {
  for (const text of outputs) {
    try {
      const parsed = JSON.parse(text.trim()) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object") continue;
      const error = parsed.error && typeof parsed.error === "object" ? parsed.error as Record<string, unknown> : {};
      if (parsed.success === false) return true;
      if ([parsed.code, parsed.errcode, parsed.errorCode, error.code].some((value) => value !== undefined && value !== null && value !== "" && value !== 0)) return true;
    } catch { /* 不是 JSON */ }
  }
  return false;
}
