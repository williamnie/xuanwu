/**
 * Gmail send（TD-2 6.2）：stdin 一行 `{idempotency_key, reply_target, text, quote_ref}` → 回到原线程回信。
 * Gmail 没有幂等键：发成功的键记在 state.json，同一个键再来直接回成功（带原消息 id），不重复发。
 *
 * 退出码：0 已发出（stdout 最后一行 receipt）；2 请求不合法；1 没发出去（没登录、服务端明确拒绝）；
 * 3 请求发出后没拿到结果（网络断了，可能已发出，宿主不重发）。
 */
import { accessToken, api, HttpError, paths, readJson, writeSecret } from "./gmail.ts";
import { buildRaw, sendPlan, type SendPlan, type SendRequest } from "./map.ts";

type State = { sent: Record<string, string> };

function receipt(id: string): never {
  process.stdout.write(`${JSON.stringify({ type: "receipt", provider_message_ref: id })}\n`);
  process.exit(0);
}

const input = (await new Response(Bun.stdin.stream()).text()).trim();
let plan: SendPlan;
try {
  plan = sendPlan(JSON.parse(input.split("\n")[0] ?? "") as SendRequest);
} catch (caught) {
  process.stderr.write(`gmail send: ${caught instanceof Error ? caught.message : String(caught)}\n`);
  process.exit(2);
}
const statePath = paths().state;
const state = readJson<State>(statePath, { sent: {} });
state.sent ??= {};
const previous = state.sent[plan.key];
if (previous !== undefined) {
  process.stderr.write(`gmail send: 这个幂等键已经发过（${previous}），不重复发\n`);
  receipt(previous);
}
let token;
try {
  token = await accessToken();
} catch (caught) {
  process.stderr.write(`gmail send: ${caught instanceof Error ? caught.message : String(caught)}\n`);
  process.exit(1);
}
const raw = buildRaw({ from: token.email, to: plan.to, subject: plan.subject, text: plan.text, ...(plan.inReplyTo ? { inReplyTo: plan.inReplyTo } : {}) });
let sent: { id: string; threadId: string };
try {
  sent = await api<{ id: string; threadId: string }>("/users/me/messages/send", token, { method: "POST", body: JSON.stringify({ raw, threadId: plan.threadId }) });
} catch (caught) {
  process.stderr.write(`gmail send: ${caught instanceof Error ? caught.message : String(caught)}\n`);
  // HTTP 错误是服务端明确拒绝了；网络断了不知道发没发出去。
  process.exit(caught instanceof HttpError ? 1 : 3);
}
state.sent[plan.key] = sent.id;
// 账本只留最近 500 条。
state.sent = Object.fromEntries(Object.entries(state.sent).slice(-500));
try {
  writeSecret(statePath, state);
} catch (caught) {
  process.stderr.write(`gmail send: 已发出，但记账失败：${caught instanceof Error ? caught.message : String(caught)}\n`);
}
receipt(sent.id);
