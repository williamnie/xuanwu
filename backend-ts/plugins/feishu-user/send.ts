/**
 * 飞书（本人）send（TD-2 6.2）：stdin 一行 `{idempotency_key, reply_target, text, quote_ref}` →
 * `im +messages-send --as user`，以你本人名义发回原会话；正文经 stdin 交给 lark-cli，不进命令行。
 *
 * 退出码：0 已发出（stdout 最后一行 receipt）；3 结果未知（lark-cli 报网络 / 内部错误，或被信号终止）；
 * 2 请求不合法或没打开「允许以你本人名义发送」；1 没发出去（幂等键交给飞书，宿主按原键重试不会重复投递）。
 */
import { lark } from "./lark.ts";
import { selfOpenIdFromStatus, sendArgs, sendExitCode, sendReceiptRef, settingBool, type SendRequest } from "./map.ts";

const input = (await new Response(Bun.stdin.stream()).text()).trim();
let request: SendRequest;
let args: string[];
try {
  request = JSON.parse(input.split("\n")[0] ?? "") as SendRequest;
  args = sendArgs(request, { sendAsUser: settingBool(process.env.FEISHU_SEND_AS_USER, true) });
} catch (caught) {
  process.stderr.write(`feishu-user send: ${caught instanceof Error ? caught.message : String(caught)}\n`);
  process.exit(2);
}
let result: Awaited<ReturnType<typeof lark>>;
try {
  const account = process.env.XUANWU_SEND_ACCOUNT;
  if (account && selfOpenIdFromStatus((await lark(["auth","status","--json"])).stdout) !== account) throw Error("飞书账号已经变化");
  result = await lark(args, request.text);
} catch (caught) {
  process.stderr.write(`feishu-user send: 无法启动 lark-cli：${caught instanceof Error ? caught.message : String(caught)}\n`);
  process.exit(1);
}
const code = sendExitCode(result.code, result.signaled);
if (code === 0) {
  const ref = sendReceiptRef(result.stdout);
  if (!ref) {
    process.stderr.write("feishu-user send: 没有可信的消息编号，结果未知\n");
    process.exit(3);
  }
  process.stdout.write(`${JSON.stringify({ type: "receipt", provider_message_ref: ref })}\n`);
  process.exit(0);
}
process.stderr.write(`${(result.stderr || result.stdout).trim().slice(0, 1000)}\n`);
if (code === 3) process.stderr.write("feishu-user send: 结果未知，可能已发出\n");
process.exit(code);
