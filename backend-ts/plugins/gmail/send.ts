/** Gmail 没有幂等键。请求前独占这个键，断网、断电都只查回执，不再投递。 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { accessToken, api, HttpError, paths, readJson, writeSecret } from "./gmail.ts";
import { buildRaw, sendPlan } from "./map.ts";

function fail(code: number, message: string): never {
  console.error(`gmail send: ${message}`);
  process.exit(code);
}
function receipt(id: string): never {
  console.log(JSON.stringify({ type: "receipt", provider_message_ref: id }));
  process.exit(0);
}
const uncertain = () => fail(3, "可能已经发出，请到 Gmail 已发送里核对，不会重发");
const input = (await new Response(Bun.stdin.stream()).text()).trim();
const plan = (() => {
  try { return sendPlan(JSON.parse(input)); }
  catch (error) { return fail(2, error instanceof Error ? error.message : "回信内容不对"); }
})();
const state = paths().state;
const dir = join(dirname(state), "deliveries");
const key = join(dir, createHash("sha256").update(plan.key).digest("hex"));
function previous(): never {
  try {
    const id = readJson<{ id?: string }>(key, {}).id;
    if (id) receipt(id);
  } catch { /* 没有可信的回执 */ }
  return uncertain();
}
if (existsSync(key)) previous();
// 升级前已发的键仍然有效。
const legacy = readJson<{ sent?: Record<string, string> }>(state, {}).sent?.[plan.key];
if (typeof legacy === "string" && legacy) receipt(legacy);
const token = await accessToken().catch(() => fail(1, "请检查网络或重新登录 Gmail"));
if (plan.account && plan.account !== token.email) fail(1, "登录账号变了，请重新核对原信");
const raw = buildRaw({ ...plan, from: token.email });
try {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(key, "{}", { mode: 0o600, flag: "wx" });
} catch {
  if (existsSync(key)) previous();
  fail(1, "发送记录写不进去，没发");
}
try {
  const sent = await api<{ id: string }>("/users/me/messages/send", token, {
    method: "POST", redirect: "error", body: JSON.stringify({ raw, threadId: plan.threadId })
  });
  if (typeof sent.id !== "string" || !sent.id.trim()) uncertain();
  try { writeSecret(key, { id: sent.id }); } catch { /* 占位还在，不会重发 */ }
  receipt(sent.id);
} catch (error) {
  if (error instanceof HttpError && [400, 401, 403, 404, 429].includes(error.status)) {
    unlinkSync(key);
    fail(1, `Gmail 拒绝了这封信（${error.status}）`);
  }
  uncertain();
}
