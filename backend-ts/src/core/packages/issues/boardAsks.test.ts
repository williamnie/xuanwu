import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { Type } from "typebox";
import type { Mail } from "../../inbox.ts";
import { buildTools } from "../../tools.ts";
import { viewText } from "../../view.ts";
import { issueFixture } from "./issueFixture.ts";
import { issuesPackage } from "./issues.ts";

let lab: Awaited<ReturnType<typeof issueFixture>> | undefined;
const dirs: string[] = [];
afterEach(() => { lab?.bench.dispose(); lab = undefined; for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

async function board(done: boolean) {
  const here = lab = await issueFixture(dirs), { bench: b } = here, { core } = b;
  await here.plan({}); await here.drag([1], "queued");
  if (done) { await here.finish("J1"); await here.drag([1], "done"); }
  const again = async () => {
    const turn = await b.turn("result", done ? "做完了" : "正在补做", { name: "活 J1", followsUp: true });
    turn.channel = turn.mails[0].channel = "code";
    const mail = done && core.store.get<Mail>("select * from inbox where who='result' and name='活 J1' order by id limit 1");
    if (mail) { core.inbox.done(turn.mails.map(one => one.id)); core.inbox.take([mail.id]); turn.mails = [mail]; turn.channel = mail.channel; }
    return turn;
  };
  await again();
  return { b, core, again, use: here.use, told: () => core.store.all("select text from conversation where how='proactive'").map(row => row.text) };
}

test("看板的活还在自动做时，换成“只有主人知道”或“要主人点头”也不能把进展说出去", async () => {
  const x = await board(false);
  for (const reply of ["only_owner_knows", "wants_action"]) for (const more of [{}, { issues: [1] }])
    await x.use("tell_owner", { reply, text: "还在验收，要继续吗？", ...more });
  for (const [name, more] of [["tell_owner", { reply: "choose" }], ["ask_owner", {}]] as const) for (const issue of [{}, { issues: [1] }])
    await x.use(name, { ...more, text: "仍在返工，要继续吗？", about: "返工", choices: ["继续", "停止"], ...issue });
  expect(x.told()).toEqual([]);
  expect(x.core.store.all("select id from todos where next_kind='ask_owner'")).toEqual([]);
});

test("停下来以后确实要主人回答的照问，同一句只问一次，说过结果也不挡真正的问题", async () => {
  const x = await board(true);
  await x.use("check_issue_reports", { issues: [1] }); viewText(x.core, x.core.loop.current!);
  await x.use("tell_owner", { reply: "just_fyi", text: "做完了。" });
  const ask = { reply: "only_owner_knows", text: "验收标准以哪份文档为准？" };
  expect(await x.use("tell_owner", ask)).not.toContain("没做");
  await x.use("tell_owner", ask);
  await x.again();
  await x.use("tell_owner", { ...ask, issues: [1] });
  expect(x.told()).toEqual(["做完了。", ask.text]);
  await x.use("tell_owner", { ...ask, text: "文档里两处写法不一样，听哪处？" });
  expect(x.told()).toHaveLength(3);
  expect(await x.use("ask_owner", { text: "按哪份改？", about: "标准", choices: ["旧版", "新版"] })).not.toContain("没做");
  expect(x.told()).toHaveLength(4);
});

test("看板上说要主人点头却没有卡，先交动作；有卡的照说", async () => {
  const x = await board(true);
  const say = { reply: "wants_action", text: "可以上线了，点了就上。" };
  expect(await x.use("tell_owner", say)).toContain("还没有卡");
  expect(x.told()).toEqual([]);
  const { core } = x, turn = core.loop.current!;
  core.plug({ id: "sample-deploy", actions: [{ name: "sample_deploy", level: "irreversible", description: "上线", params: Type.Object({ version: Type.String() }),
    preview: () => "上线", run: async () => { throw Error("考题里不真的上线"); } }] });
  core.gate.request("sample_deploy", { version: "1.2.5" }, turn, {});
  expect(core.gate.cardFor(turn)).toBe(true);
  expect(await x.use("tell_owner", say)).not.toContain("没做");
  expect(x.told()).toEqual([say.text]);
});

test("活还在做但有没核实的推送风险，要紧的问题不挡", async () => {
  const { openShop } = await import("../delivery/shopFixture.ts");
  const { businessPause } = await import("../../collaboration/commands.ts");
  const waiting = Promise.withResolvers<string>();
  const x = await openShop({ ai: () => waiting.promise });
  try {
    const { core, clock } = x.b;
    const pack = issuesPackage({ dir: x.dir + "/board", now: () => clock.now(), home: () => x.dir, own: () => undefined });
    core.plug(pack);
    await pack.outside!({ act: "create", by: "测试", issues: [{ title: "更新首页", project: "~/repo", body: "验收：远端内容正确", then: "push" }] }, "本机");
    await pack.page!.press({ act: "move", issues: [1], to: "queued" });
    await x.b.pass(6);
    await x.until(() => expect(x.asks).toHaveLength(1));
    await businessPause(core, 1, await x.b.turn("owner", "先别推送"));
    const turn = await x.b.turn("result", "执行机还在写", { name: "活 J1", followsUp: true });
    turn.channel = turn.mails[0].channel = "code";
    await buildTools(core).find(one => one.name === "tell_owner")!.execute("t", { reply: "only_owner_knows", text: "暂停还没确认，可能已经推出去，要强制停吗？" } as never, undefined, undefined, undefined as never);
    expect(core.store.all("select text from conversation where how='proactive'")).toHaveLength(1);
  } finally { waiting.resolve("没提交，未推送"); await x.close(); }
}, 15_000);

for (const changed of [false, true]) test(`干活的交回来等验收时：${changed ? "已有改动，先验收，不问要不要继续" : "什么都没改、只带回一个取舍，照样问主人"}`, async () => {
  const { openShop } = await import("../delivery/shopFixture.ts");
  const x = await openShop({ ai: ({ repo }) => {
    if (!changed) return "按发布时间还是推荐顺序？\n没提交：等待排序口径";
    repo.append("export.txt", "一行\n");
    return "提交：" + repo.commit("排序", "export.txt");
  } });
  try {
    const { core, clock } = x.b;
    const pack = issuesPackage({ dir: x.dir + "/board", now: () => clock.now(), home: () => x.dir, own: () => undefined });
    core.plug(pack);
    await pack.page!.press({ act: "create", project: "~/repo", goal: "调整排序", queue: true });
    const check = await x.done();
    const turn = await x.b.turn("result", "交回来了", { name: "活 " + check.jobRef, followsUp: true });
    turn.channel = turn.mails[0].channel = "code";
    await buildTools(core).find(one => one.name === "ask_owner")!.execute("t", { text: "按哪种顺序？", about: "排序", choices: ["发布时间", "推荐顺序"] } as never, undefined, undefined, undefined as never);
    expect(core.store.all("select text from conversation where how='proactive'")).toHaveLength(changed ? 0 : 1);
  } finally { await x.close(); }
}, 15_000);
