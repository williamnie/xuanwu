import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "../exam/bench.ts";
import { buildTools } from "../tools.ts";
import { viewText } from "../view.ts";
import type { Worker } from "../package.ts";
import { asksOnly } from "./readOnlyResult.ts";
import { recordFacts } from "./store.ts";

let b: Bench;
afterEach(() => b?.dispose());

async function looked(text: string, goal: string, options: { kind?: string } = {}) {
  b = await bench();
  const kind = options.kind ?? "research", { core } = b, db = core.store;
  const jobs = new Map<string, Parameters<Worker["start"]>[0]>();
  if (kind !== "research") core.jobs.workers.set(kind, { name: kind, level: "look", description: "只读",
    start: job => { jobs.set(job.id, job); return { stop: async () => 0 }; } });
  const tools = () => buildTools(core);
  const use = async (name: string, args: object) => {
    const got = await tools().find(t => t.name === name)!.execute(crypto.randomUUID(), args as never, undefined, undefined, undefined as never);
    return (got.content[0] as { text: string }).text;
  };
  const turn = await b.turn("other", text), mail = turn.mails[0], at = b.clock.now();
  const [sourceId] = recordFacts(db, [{ v: 1, source: "inbox", accountKey: "local", nativeId: "ask", revision: "1", kind: "chat", chatKey: mail.channel,
    actorKey: mail.sender!, recipientKey: "local", origin: "other", direction: "incoming", occurredAt: at, receivedAt: at, ref: "inbox:ask", text }], { inboxIds: [mail.id] });
  expect(await use("update_matter", { operation: "track", sourceId, goal, reason: "同事的请求" })).toContain("已记录事项");
  expect(await use("save_todo", { sourceId, title: goal, want: goal, next: "wait_for", next_step: "看结果" })).toContain("T1");
  expect(await use("job_" + kind, { task: "只调查项目位置和发布路径", todo: "T1" })).toContain("J1");
  b.end();
  const finish = async (ok = true, result = "已定位仓库，仍待部署") => {
    b.clock.set(b.clock.now() + 1000);
    (kind === "research" ? b.world.jobs : jobs).get("J1")!.finish(ok, result);
  };
  const back = async () => {
    const t = await b.turn("result", "调查结果", { todo: 1 });
    core.store.run("update inbox set name='活 J1',channel=? where id=?", kind, t.mails[0].id);
    Object.assign(t.mails[0], { name: "活 J1", channel: kind }); t.name = "活 J1"; t.channel = kind;
    return viewText(core, t);
  };
  const progress = () => db.get("select progress from matter_obligations")!.progress;
  return { core, db, use, finish, back, progress };
}

for (const kind of ["research", "code_look", "agent", "command"])
  test(`要求发布，只派了只读的 ${kind}：查完了不算交付，也没有交付凭证`, async () => {
    const x = await looked("将最新修改发布到测试环境", "发布最新修改", { kind });
    await x.finish();
    expect(x.core.jobs.row(1).state).toBe("done");
    expect(x.progress()).toBe("pending");
    expect(x.db.all("select * from source_events where kind='delivery'")).toEqual([]);
    expect(x.db.get("select state from matters")!.state).toBe("open");
    // 结果回合再核一遍，照样不算。
    const seen = await x.back();
    expect(x.progress()).toBe("pending");
    expect(seen).toContain("只是查证");
    expect(seen).toContain("还没办");
  });

test("结果里自称已经部署也不算，只认程序核实的交付", async () => {
  const x = await looked("将最新修改发布到测试环境", "发布最新修改");
  await x.finish(true, "已部署到测试环境，全部完成");
  await x.back();
  expect(x.progress()).toBe("pending");
});

test("目标写成查资料也不能把原话要的发布改没了", async () => {
  const x = await looked("将最新修改发布到测试环境", "核实发布路径");
  await x.finish();
  expect(x.progress()).toBe("pending");
});

test("首个结果回合说不用打扰：责任还欠着、事项还开着，不会被免回结掉", async () => {
  const x = await looked("将最新修改发布到测试环境", "发布最新修改");
  await x.finish(); await x.back();
  expect(await x.use("tell_owner", { reply: "just_fyi", when: "skip" })).not.toContain("没做");
  expect(x.progress()).toBe("pending");
  expect(x.db.get("select state from matters")!.state).toBe("open");
});

test("首个结果回合不能凭查证拟稿：办好了、上线了、查到哪了都不出卡，跟主人说进展照常", async () => {
  const x = await looked("将最新修改发布到测试环境", "发布最新修改");
  await x.finish(); await x.back();
  for (const reply_text of ["已经处理好了，请查收", "测试环境上线了。", "已找到仓库，还没部署。"])
    expect(await x.use("draft_reply", { text: "拟好了", reply_text })).toContain("只是查证");
  expect(x.core.gate.open()).toHaveLength(0);
  expect(x.db.all("select * from matter_outbox")).toEqual([]);
  expect(x.progress()).toBe("pending");
  expect(await x.use("tell_owner", { reply: "just_fyi", text: "仓库找到了，还没部署。" })).toContain("告诉主人");
  expect(b.world.effects()).toEqual([]);
});

for (const [text, goal] of [["登录报错了，看一下", "看登录报错"], ["看一下能否把这版推到生产，能就帮我发", "核实能否推生产"], ["首页按钮变成蓝色", "核对首页按钮"], ["查一下日志。把服务重启了", "查日志"]])
  test(`拿不准或者半句要办的，查完不算办完：${text}`, async () => {
    const x = await looked(text, goal);
    await x.finish(true, "查清楚了");
    await x.back();
    expect(x.progress()).toBe("pending");
  });

test("原件撤回或改过，不能凭旧登记算交付", async () => {
  for (const change of ["unavailable='revoked'", "newer"]) {
    const x = await looked("核对合同", "合同");
    if (change === "newer") recordFacts(x.db, [{ v: 1, source: "inbox", accountKey: "local", nativeId: "ask", revision: "2", kind: "chat", chatKey: "工作单聊",
      actorKey: "fake:张三", recipientKey: "local", origin: "other", direction: "incoming", occurredAt: b.clock.now(), receivedAt: b.clock.now(), ref: "inbox:ask", text: "把合同寄了" }]);
    else x.db.run("update source_events set " + change);
    await x.finish(true, "核对完了");
    expect(x.progress()).toBe("pending");
    b.dispose();
  }
  b = undefined as never;
});

for (const [text, goal] of [["帮我查一下发布到测试环境要走什么流程", "查发布流程"], ["测试环境为什么部署失败了？", "查失败原因"], ["核对合同", "合同"]])
  test(`本来就只要查证的照旧算交付，可以拟稿：${text}`, async () => {
    const x = await looked(text, goal);
    await x.finish(true, "查清楚了");
    expect(x.progress()).toBe("delivered");
    await x.back();
    await x.use("draft_reply", { text: "拟好了", reply_text: "查清楚了，流程是先合并再跑流水线。" });
    expect(x.core.gate.open()).toHaveLength(1);
    expect(b.world.effects()).toEqual([]);
  });

test("查证没做成，什么都不算交付", async () => {
  const x = await looked("核对合同", "合同");
  await x.finish(false, "没查到");
  expect(x.progress()).toBe("pending");
});

test("只有整段都在问情况才算查完即办完，拿不准的不算", () => {
  for (const text of ["查一下发布到测试环境的流程", "怎么部署到测试环境？", "部署失败的原因是什么", "已经发布到测试环境了吗？", "看看最新修改", "修复进度怎么样了", "核对合同", "什么时候上线？",
    "下周二是几号？", "你好，登录报错了，帮我查一下原因，谢谢", "请核实 DEV 的上传故障", "能不能帮我查一下日志", "看一下能否把这版推到生产", "how do we deploy to staging?", "check why the release failed"])
    expect([text, asksOnly(text)]).toEqual([text, true]);
  for (const text of ["将最新修改发布到测试环境", "修复登录并确认可用", "修复问题", "排查原因并修复", "查清楚后发布到测试环境", "确认没问题就上 dev", "今天能发到测试环境吗？", "把首页按钮变成蓝色",
    "看一下能否把这版推到生产，能就帮我发", "把这个分支合并一下", "给他开通访问", "转告小王明天开会", "先看看，再部署到 dev", "看下这个 bug", "登录报错了", "登录报错了，看一下", "怎么还没修好？",
    "查原因修一下", "按钮改成蓝色怎么样？", "这个你跟一下", "合同", "", "please deploy it to staging", "check the logs and fix the crash", "make the button blue"])
    expect([text, asksOnly(text)]).toEqual([text, false]);
});
