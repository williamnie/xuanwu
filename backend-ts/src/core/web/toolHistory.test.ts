import { afterEach, expect, test } from "bun:test";
import { Type } from "typebox";
import { fauxAssistantMessage as say, fauxToolCall as call } from "@earendil-works/pi-ai";
import { closeWeb, lab, openWeb } from "../exam/web.ts";
import { dayKey } from "../clock.ts";
import type { Line, ToolDetail } from "./history.ts";

afterEach(closeWeb);
const uses = (...calls: ReturnType<typeof call>[]) => say(calls, { stopReason: "toolUse" });
const path = (line: number, call: number) => "/api/talk?line=" + line + "&call=" + call;
type Web = Awaited<ReturnType<typeof openWeb>>;
async function detail(web: Web, line: Line, index: number) {
  const response = await web.get(path(line.id, line.tools![index].id));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  return await response.json() as ToolDetail;
}
async function answer(web: Web, text = "看一下") {
  await web.post("say", { text });
  const state = await web.until(s => s.talk.some(line => line.how === "reply"));
  return state.talk.find(line => line.how === "reply")!;
}

test("同一回复的失败、拒绝、重复查询及异常都有独立记录，不把尝试显示为已完成", async () => {
  const args = { issues: [40, 41, 43] };
  const web = await openWeb([uses(call("test_move", args), call("check_issue_reports", args),
    call("test_move", args), call("test_move", args)), say("处理完了")]);
  let n = 0;
  lab!.core.plug({ id: "fixture", actions: [{ name: "test_move", level: "look", description: "测试",
    params: Type.Object({ issues: Type.Array(Type.Integer()) }), preview: () => "挪到完成", trace: () => "挪到完成",
    async run() {
      await Bun.sleep(12);
      if (++n === 3) throw new Error("测试异常");
      return n === 1 ? { ok: false, text: "没有通过程序验收，不能挪到完成" } : { ok: true, text: "只有详情才能看见的返回" };
    } }] });
  const line = await answer(web);
  expect(line.tools?.map(c => [c.name, c.status])).toEqual([
    ["tool_search", "success"], ["test_move", "failed"], ["check_issue_reports", "failed"], ["test_move", "success"], ["test_move", "failed"],
  ]);
  expect(new Set(line.tools?.map(c => c.id)).size).toBe(5);
  const first = await detail(web, line, 1);
  expect(first.args).toEqual(args);
  expect(first.result).toContain("不能挪到完成");
  expect(first.durationMs).toBeGreaterThanOrEqual(8);
  expect((await detail(web, line, 2)).result).toContain("没做");
  expect((await detail(web, line, 3)).result).toBe("只有详情才能看见的返回");
  expect((await detail(web, line, 4)).result).toContain("测试异常");
  const state = await web.state();
  expect(JSON.stringify(state)).not.toContain("只有详情才能看见的返回");
  expect(state.talk.find(l => l.how === "owner")?.tools).toBeUndefined();
  expect((await web.get(path(state.talk[0].id, first.id))).status).toBe(404);
  const day = await (await web.get("/api/talk?day=" + dayKey(line.at))).json();
  expect(day.talk.find((l: Line) => l.id === line.id).tools).toEqual(line.tools);
});

test("未执行的错误参数也有失败记录，普通返回不靠成功失败字眼猜状态", async () => {
  const web = await openWeb([uses(call("look_history", {}), call("look_history", { query: "失败" })), say("查过了")]);
  const line = await answer(web, "看看失败原因");
  expect(line.tools?.map(c => c.status)).toEqual(["failed", "success"]);
  expect((await detail(web, line, 0)).result).toBeTruthy();
  expect((await detail(web, line, 1)).args).toEqual({ query: "失败" });
});

test("待确认不标成功，执行后按同一编号读回真实回执，工具的原返回不丢", async () => {
  const web = await openWeb([uses(call("deploy_production", { project: "项目甲", version: "1.2.3" })), say("等倒计时。")]);
  const line = await answer(web, "把项目甲 1.2.3 上生产");
  const before = await detail(web, line, 0);
  expect(before.status).toBe("pending");
  expect(before.receipt).toBeUndefined();
  await web.post("shown", { refs: ["A1"] });
  await web.post("forward", { minutes: 1 });
  await web.until(state => state.talk.find(row => row.id === line.id)?.tools?.[0]?.status === "success", 9);
  const after = await detail(web, line, 0);
  expect(after.id).toBe(before.id);
  expect(after.receipt).toBeTruthy();
  expect(after.result).toBe(before.result);
}, 15000);

test("旧流水只展示有依据的字段，点开按消息授权，不能串回合、越过未展示的消息或猜测耗时", async () => {
  const web = await openWeb();
  const { store, journal, clock } = lab!.core;
  const at = clock.now();
  const save = (turn: number, held = 0) => store.insert("conversation", { at, turn, held, how: "reply", text: "还没改成", channel: "网页", did: '["挪到完成"]' });
  const old = save(378), held = save(379, 1), other = save(380);
  const id = journal.add("call", { turn: 378, status: "move_issue", text: '{"issues":[40,41,43],"token":"not-for-the-ui"}' });
  journal.add("did", { turn: 378, text: "挪到完成" });
  journal.add("call", { turn: 378, status: "check_issue_reports", text: '{"issues":[40]}' });
  const secret = journal.add("call", { turn: 379, status: "private", text: "{}" });
  const line = (await web.state()).talk.find(one => one.id === old)!;
  expect(line.tools?.map(t => t.name)).toEqual(["move_issue", "check_issue_reports"]);
  const data = await detail(web, line, 0);
  expect(data).toMatchObject({ id, legacy: true, status: "unknown" });
  expect(data.durationMs).toBeUndefined();
  expect(data.result).toBeUndefined();
  expect(JSON.stringify(data)).not.toContain("not-for-the-ui");
  for (const pair of [[held, secret], [other, id], [old, secret]]) expect((await web.get(path(pair[0], pair[1]))).status).toBe(404);
  expect((await web.get("/api/talk?line=1&call=-1")).status).toBe(400);
});

test("参数和结果脱敏，正文只按需读取，保留图片数量和空字符串返回", async () => {
  const web = await openWeb([uses(call("show_demo", { password: "sensitive-arg" }), call("show_demo", { password: "next" })), say("查完了")]);
  let count = 0;
  lab!.core.plug({ id: "demo", actions: [{ name: "show_demo", level: "look", description: "测试",
    params: Type.Object({ password: Type.String() }), preview: () => "查看",
    async run(args) {
      if (count++) return { ok: true, text: "" };
      expect(args.password).toBe("sensitive-arg");
      return { ok: true, text: '{"token":"sensitive-result","id":45}', images: [{ type: "image", data: "YWJj", mimeType: "image/png" }] };
    } }] });
  const line = await answer(web);
  expect(line.tools?.map(c => c.name)).toEqual(["tool_search", "show_demo", "show_demo"]);
  const first = await detail(web, line, 1);
  expect(first.images).toBe(1);
  expect(JSON.stringify(first)).not.toMatch(/sensitive-|YWJj/);
  expect(JSON.parse(first.result!)).toMatchObject({ id: 45 });
  expect((await detail(web, line, 2)).result).toBe("");
  expect(JSON.stringify(lab!.core.store.all("select text from journal where kind='call'"))).not.toContain("sensitive-arg");
  expect(JSON.stringify(lab!.core.store.all("select * from tool_results"))).not.toContain("sensitive-result");
});

test("回执丢失先显示未知，事后查证改成成功且保留工具原始返回", async () => {
  const web = await openWeb([uses(call("check_fixture", {})), say("暂时没有回执。"), uses(call("check_action", { id: "A1" })), say("已核实。")]);
  lab!.core.plug({ id: "recheck", actions: [{ name: "check_fixture", description: "测试", level: "change", waits: true,
    params: Type.Object({}), preview: () => "测试回执",
    async run() { throw new Error("模拟断线"); }, async check() { return "done"; } }] });
  const first = await answer(web);
  expect(first.tools?.map(c => c.name)).toEqual(["tool_search", "check_fixture"]);
  const missed = await detail(web, first, 1);
  expect(missed.status).toBe("unknown");
  expect(missed.result).toContain("模拟断线");
  await web.post("say", { text: "再查一下" });
  await web.until(s => s.talk.filter(row => row.how === "reply").length === 2);
  const after = await detail(web, first, 1);
  expect(after.status).toBe("success");
  expect(after.result).toBe(missed.result);
  expect(after.receipt).toContain("确实做成了");
});

test("旧摘要不泄露敏感字段，工具详情在同回合还有未汇报内容时不可读", async () => {
  const web = await openWeb();
  const { store, journal, clock } = lab!.core;
  const text = "检查 --token secret-fixture";
  const line = store.insert("conversation", { at: clock.now(), turn: 76, how: "proactive", text: "进展", channel: "主动", did: JSON.stringify([text]) });
  store.insert("conversation", { at: clock.now(), turn: 76, how: "proactive", text: "明天再报", channel: "主动", held: 1 });
  const callId = journal.add("call", { turn: 76, status: "run_command", text: JSON.stringify({ command: text }) });
  journal.add("did", { turn: 76, text });
  const state = await web.state();
  expect(state.talk.find(l => l.id === line)?.tools).toBeUndefined();
  expect(JSON.stringify(state)).not.toContain("secret-fixture");
  expect((await web.get(path(line, callId))).status).toBe(404);
});

test("已取消和未确认的动作不记成功，重开中枢后仍能按相同编号读详情", async () => {
  const web = await openWeb([uses(call("deploy_production", { project: "项目甲", version: "1" })), say("等待执行。")]);
  const line = await answer(web);
  const first = await detail(web, line, 0);
  expect(first.status).toBe("pending");
  await web.post("cancel", { ref: "A1" });
  await web.stop();
  const again = await openWeb([], web.dir);
  const after = await detail(again, line, 0);
  expect(after).toMatchObject({ id: first.id, status: "cancelled", result: first.result, args: first.args, durationMs: first.durationMs });
});
