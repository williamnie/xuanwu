import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage as say, fauxToolCall as call } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { closeWeb, lab, openWeb } from "../exam/web.ts";
import { newCode } from "../web/browsers.ts";

afterEach(closeWeb);

async function setup() {
  const web = await openWeb([say([call("mail", { text: "甲" })], { stopReason: "toolUse" }), say("等你点"), say("")], undefined, true);
  const sent: string[] = [];
  let title = "发信";
  const core = lab!.core;
  core.plug({ id: "mail", actions: [{ name: "mail", level: "send", description: "发信", params: Type.Object({ text: Type.String() }),
    preview: () => title, run: async (args: any) => { sent.push(args.text); return { ok: true, text: "发了" }; } }] });
  const pair = await web.post("pair", { name: "测试桌宠", kind: "pet", code: newCode(web.dir) });
  const uri = new URL((await pair.json() as { uri: string }).uri);
  const base = "http://127.0.0.1:" + new URL(uri.searchParams.get("hub")!).port;
  const ask = (ref: string, body?: unknown) => fetch(base + "/api/app/cards/" + ref + "/approval", {
    headers: { authorization: "Bearer " + uri.searchParams.get("token"), "content-type": "application/json" },
    method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
  });
  const read = async (ref: string) => {
    const response = await ask(ref);
    expect(response.status).toBe(200);
    return await response.json() as { version: string; card: { id: string; updated_at: string; headline: string } };
  };
  await web.post("say", { text: "发一封" });
  const state = await web.until(s => s.waiting.some(item => item.kind === "card") && !s.thinking);
  return { web, state, core, sent, read, ask, rename: () => { title = "Send email"; } };
}

test("桌面审批按本次中枢的单条操作核对，换语言、看过、别的待办变化都能确认，只执行一次", async () => {
  const { web, state, sent, read, ask, rename } = await setup();
  const { ref, approvalVersion } = state.waiting[0];
  expect(approvalVersion).toMatch(/^[0-9a-f]{64}$/);
  rename();
  await web.post("shown", { refs: [ref] });
  // 第一次设备请求激活配对后才可请求下一台。
  const current = await read(ref);
  expect(current.version).toBe(approvalVersion!);
  expect(current.card.headline).toBe("Send email");
  const pair = web.post("pair", { name: "另一台", kind: "phone" });
  const changed = await web.until(s => s.asks.length === 1);
  expect(changed.subjectsVersion).not.toBe(state.subjectsVersion);
  expect(changed.waiting[0].approvalVersion).toBe(approvalVersion);
  const w = changed.asks[0], other = await read(w.ref);
  expect(other.version).toBe(w.approvalVersion!);
  expect(other.version).not.toBe(current.version);
  const body = { decision: "approve", version: current.version, expected_updated_at: current.card.updated_at };
  expect((await ask(w.ref, { ...body, expected_updated_at: other.card.updated_at })).status).toBe(409);
  expect((await ask(w.ref, { ...body, version: other.version, expected_updated_at: other.card.updated_at })).status).toBe(200);
  expect((await pair).status).toBe(200);
  expect((await ask(ref, { ...body, version: undefined })).status).toBe(409);
  expect((await ask(ref, { ...body, expected_updated_at: "old" })).status).toBe(409);
  expect((await ask(ref, body)).status).toBe(200);
  expect((await ask(ref, body)).status).toBe(409);
  await web.until(() => sent.length === 1);
  expect(sent).toEqual(["甲"]);
}, 30_000);

test("桌面确认框打开后，同编号同时间同标题换参数，旧确认失效，过期后也不能签", async () => {
  const { state, core, sent, read, ask } = await setup();
  const ref = state.waiting[0].ref, id = Number(ref.slice(1));
  const first = await read(ref);
  core.store.run("update grants set args=? where id=?", JSON.stringify({ text: "乙" }), id);
  const next = await read(ref);
  expect(next.card).toEqual(first.card);
  expect(next.version).not.toBe(first.version);
  const body = { decision: "approve", version: first.version, expected_updated_at: first.card.updated_at };
  expect((await ask(ref, body)).status).toBe(409);
  core.store.run("update grants set latest_at=? where id=?", core.clock.now() - 1, id);
  expect((await ask(ref)).status).toBe(409);
  expect((await ask(ref, { ...body, version: next.version })).status).toBe(409);
  expect(sent).toEqual([]);
}, 30_000);

test("长期授权范围改了，旧确认失效；中枢重启后同一条也要重看", async () => {
  const { web, core, read, ask } = await setup();
  const spec = { who: ["张三"], action: "mail", args: { text: "甲" }, times: 1, period: "day", until: "2099-01-01", why: "测试" };
  const id = core.store.insert("grants", { kind: "standing", action: "mail", state: "card", spec: JSON.stringify(spec), created_at: Date.now(), updated_at: Date.now() });
  const ref = "G" + id, first = await read(ref);
  expect((await web.state()).grants.find(g => g.ref === ref)?.approvalVersion).toBe(first.version);
  core.store.run("update grants set spec=? where id=?", JSON.stringify({ ...spec, times: 2 }), id);
  expect((await ask(ref, { decision: "approve", version: first.version, expected_updated_at: first.card.updated_at })).status).toBe(409);
  const current = (await read(ref)).version;
  await web.stop();
  const again = await openWeb([], web.dir, true);
  const restored = (await again.state()).grants.find(g => g.ref === ref);
  expect(restored?.approvalVersion).toMatch(/^[0-9a-f]{64}$/);
  expect(restored?.approvalVersion).not.toBe(current);
}, 30_000);
