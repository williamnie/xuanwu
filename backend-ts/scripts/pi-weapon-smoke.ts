#!/usr/bin/env bun
/**
 * R6.3：玄武武器冒烟。对指定 hub 发一句话，看玄武有没有用上预期的技能或 MCP。
 *
 *   XUANWU_HUB_URL=http://<hub>:3008 XUANWU_HUB_TOKEN=<token> \
 *     bun scripts/pi-weapon-smoke.ts --say "用 X 技能查一下明天的日程" --expect <技能 id 或 mcp 服务/工具，如 playwright 或 calendar/list_events>
 *
 * - 地址、令牌只从环境变量读，不写进仓库，也不打印。
 * - 单独开一个会话（id 以 pi-weapon-smoke- 开头），不碰手机上那条对话。
 * - 只调三个接口：建会话、发一句话、读账本（GET /api/pi/brain/events）。不调任何批准、发送、执行接口。
 *   注意：玄武在这一轮里仍可能按授权调用工具或出待确认卡片，和平时对话一样经 Action Gate。
 * - 退出码：0 用上了，1 没用上或调用失败，2 用法或网络错误。
 */
const hub = (process.env.XUANWU_HUB_URL ?? "").replace(/\/+$/, "");
const token = process.env.XUANWU_HUB_TOKEN ?? "";
const args = process.argv.slice(2);
const flag = (name: string) => { const index = args.indexOf(`--${name}`); return index >= 0 ? args[index + 1] ?? "" : ""; };
const say = flag("say");
const expected = flag("expect");
if (!hub || !say || !expected) {
  console.error("用法：XUANWU_HUB_URL=… XUANWU_HUB_TOKEN=… bun scripts/pi-weapon-smoke.ts --say \"…\" --expect <技能 id 或 服务/工具>");
  process.exit(2);
}
const headers = { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) };

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(`${hub}${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
  if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path} → ${response.status} ${(await response.text()).slice(0, 200)}`);
  return response;
}

/** 读完 SSE 流，返回最后一个带 text 字段的事件里的文字。 */
async function lastText(response: Response): Promise<string> {
  const body = await response.text();
  let text = "";
  for (const line of body.split("\n")) {
    if (!line.startsWith("data: ")) continue;
    try {
      const data = JSON.parse(line.slice(6)) as Record<string, unknown>;
      if (typeof data.text === "string" && data.text.trim()) text = data.text;
    } catch { /* 不是 JSON 的行跳过 */ }
  }
  return text;
}

try {
  const started = new Date();
  const id = `pi-weapon-smoke-${started.getTime()}`;
  // 用账本 id 而不是本机时钟划界：本机和 hub 的时钟可能差几十秒。
  type LedgerEvent = { id: number; kind: string; subject_ref: string; title: string; created_at: string; detail?: { ok?: boolean } };
  const before = await (await call("/api/pi/brain/events?origin=weapon&hours=24&limit=1")).json() as { events: LedgerEvent[] };
  const baseline = before.events[0]?.id ?? 0;
  await call("/api/pi/conversations", { method: "POST", body: JSON.stringify({ id, title: "武器冒烟" }) });
  const reply = await lastText(await call(`/api/pi/conversations/${encodeURIComponent(id)}/messages`, {
    method: "POST", body: JSON.stringify({ prompt: say })
  }));
  const ledger = await (await call("/api/pi/brain/events?origin=weapon&hours=24&limit=100")).json() as { events: LedgerEvent[] };
  const used = ledger.events.filter((event) => event.id > baseline);
  const hits = used.filter((event) => event.subject_ref === `skill:${expected}` || event.subject_ref === `mcp:${expected}`
    || event.subject_ref.endsWith(`/${expected}`));
  const failed = hits.some(event => event.detail?.ok === false);
  const hit = hits.length > 0;
  console.log(`这一轮用到的武器：${used.length ? used.map((event) => event.subject_ref).join("、") : "（没有）"}`);
  console.log(`预期 ${expected}：${failed ? "调用了但失败" : hit ? "用上了" : "没用上"}`);
  console.log(`玄武的回复（前 200 字）：${Array.from(reply).slice(0, 200).join("") || "（空）"}`);
  process.exit(hit && !failed ? 0 : 1);
} catch (error) {
  console.error(`冒烟失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
