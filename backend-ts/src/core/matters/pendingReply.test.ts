import { afterEach, expect, test } from "bun:test";
import type { Bench } from "../exam/bench.ts";
import { chatDesk } from "../exam/chatDesk.ts";

let b: Bench;
afterEach(() => b?.dispose());
/** 从原话登记、建单到拟稿。send 是主人点头以后，假渠道真的回了执。 */
async function asked(text: string, goal: string, more: { job?: boolean; todo?: boolean } = {}) {
  const x = await chatDesk(); b = x.b;
  const { core, db } = x, { ids: [e] } = await x.receive([text]);
  await x.track(e, goal);
  if (more.todo !== false) expect(await x.save(goal, { sourceId: e })).toContain("T1");
  if (more.job) {
    core.jobs.workers.set("code_look", { name: "code_look", level: "look", description: "只读", start: () => ({ stop: async () => 0 }) });
    expect(await x.use("job_code_look", { task: "看部署方式", todo: "T1" })).toContain("J1");
  }
  const draft = (reply_text: string, extra = {}) => x.use("draft_reply", { text: "拟好了", reply_text, ...extra });
  const send = async () => { b.end(); expect(core.gate.approve(1)).toBe(true); await b.pass(6); core.tick(); };
  const now = () => ({ progress: db.get("select progress from matter_obligations")!.progress, matter: db.get("select state from matters")!.state });
  return { ...x, e, draft, send, now };
}
const deploy = "帮我把新版部署到测试环境。";

for (const job of [false, true]) for (const source of [false, true])
  test(`要动手的事没有核实过的结果，不能拟成办好了（${job ? "调查还在跑" : "没派过活"}，${source ? "带" : "不带"}原件号）`, async () => {
    const x = await asked(deploy, "发布新版", { job }), more = source ? { sourceId: x.e } : {};
    for (const text of ["已核实并部署成功。", "测试环境上线了。", "搞定了，请验收", "deployed to test"]) expect([text, await x.draft(text, more)]).toEqual([text, expect.stringContaining("没做")]);
    expect(x.core.gate.open()).toEqual([]);
    expect(x.all("select * from matter_outbox")).toEqual([]);
    expect(x.now()).toEqual({ progress: "pending", matter: "open" });
  });

for (const text of ["要发布哪个版本？", "已经查到仓库位置，还没发布。", "收到，等你确认版本。", "版本号发我一下", "已核实仓库，部署好了告诉你"])
  test(`问清楚、说进展照样能回，发出去也还欠着：${text}`, async () => {
    const x = await asked(deploy, "发布新版");
    expect(await x.draft(text, { sourceId: x.e })).not.toContain("没做");
    await x.send();
    expect(b.world.effects()).toHaveLength(1);
    expect(x.now()).toEqual({ progress: "responded", matter: "open" });
  });

for (const [text, goal] of [["登录报错了", "登录恢复"], ["这个你弄一下", "发布新版"], ["首页按钮变成蓝色", "按钮颜色"]])
  test(`没说“帮我”的要求和故障也一样：${text}`, async () => {
    const x = await asked(text, goal, { todo: false });
    expect(await x.draft("已经修好了。")).toContain("没做");
    expect(await x.draft("具体是哪个页面？")).not.toContain("没做");
    await x.send();
    expect(x.now()).toEqual({ progress: "responded", matter: "open" });
  });

for (const [text, goal, reply] of [["帮我查下合同里写的日期。", "合同日期", "合同里写的是明天。"], ["会议改到三点行吗？", "会议时间", "可以，三点见。"], ["已经发布到测试环境了吗？", "核实发布情况", "已经发布了。"], ["团建定在哪天？", "团建日期", "周五。"]])
  test(`本来就是问事情或征求同意的，答完就算办完：${text}`, async () => {
    const x = await asked(text, goal, { todo: false });
    expect(await x.draft(reply)).not.toContain("没做");
    await x.send();
    expect(x.now()).toEqual({ progress: "notified", matter: "closed" });
  });

test("主人自己说办完了，可以告诉对方，发出去就了结；主脑自己结的单不算凭据", async () => {
  for (const owner of [true, false]) {
    const x = await asked(deploy, "发布新版");
    if (owner) await b.turn("owner", "T1 我自己部署好了");
    else await b.turn("result", "查过了", { todo: 1 });
    expect(await x.use("save_todo", { id: "T1", state: "done", known: "部署好了" })).not.toContain("没做");
    b.end();
    const mail = x.db.get("select * from inbox where key like 'request-done:%'");
    if (!mail) throw Error("没有回看原请求的信");
    const turn = await b.turn("self", "回看");
    turn.mails = [mail as never]; turn.todo = 1; turn.channel = mail.channel;
    const said = await x.draft("测试环境已经部署好了。");
    if (!owner) { expect(said).toContain("没做"); b.dispose(); continue; }
    expect(said).not.toContain("没做");
    await x.send();
    expect(x.now()).toEqual({ progress: "notified", matter: "closed" });
    b.dispose();
  }
  b = undefined as never;
});
