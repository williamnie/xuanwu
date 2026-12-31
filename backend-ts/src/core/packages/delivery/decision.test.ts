import { expect, test } from "bun:test";
import { fauxAssistantMessage as say, fauxToolCall as call } from "@earendil-works/pi-ai";
import { fauxBrain } from "../../exam/faux.ts";
import { openShop } from "./shopFixture.ts";

const use = (name: string, args: Record<string, unknown>) => say([call(name, args)], { stopReason: "toolUse" });

test("代码 AI 回信提问，玄武给原作者下一步，收到补做结果再看改动验收", async () => {
  const question = "导出时间用秒还是毫秒？", decision = "按界面已有的秒数显示，注明单位后复测";
  const x = await openShop({ ai({ n, repo, ran }) {
    if (n === 1) return question + "\n没提交：等确认单位";
    repo.edit();
    ran();
    return "测试通过\n提交：" + repo.commit("注明秒", "export.txt");
  } });
  try {
    const check = (verdict: string, reason: string) => {
      const view = x.now()!;
      return use("record_delivery_check", {
        deliveryId: view.deliveryId, rev: view.rev, candidateId: view.candidateId, attemptId: view.attemptId,
        items: view.requirements.map(one => ({ requirementId: one.id, verdict, reason })),
      });
    };
    const messages: string[] = [];
    const { brain } = await fauxBrain([
      ctx => { messages.push(JSON.stringify(ctx.messages.filter(m => m.role === "user"))); return check("fail", decision); },
      say(""),
      () => use("look_code", { job: x.now()!.jobRef }),
      ctx => { messages.push(JSON.stringify(ctx.messages.filter(m => m.role === "toolResult"))); return check("pass", "单位已核实"); },
      say(""), say(""),
    ]);
    const { core } = x.b;
    core.options.brain = brain;
    await x.b.pass(0); // 先处理每日例行检查
    await x.ask("导出时间沿用界面单位，界面显示秒");
    await x.until(() => expect(x.now()?.phase).toBe("delivered"));
    await core.idle();
    expect(messages[0]).toContain(question);
    expect(messages[1]).toContain("单位是秒");
    expect(x.asks).toHaveLength(2);
    expect(x.asks[1].thread).toBe("原来的对话");
    expect(x.asks[1].prompt).toContain(decision);
    expect(x.asks[1].prompt).toContain("不推送");
    expect(core.gate.open()).toHaveLength(0);
    expect(core.store.all("select id from conversation where how='proactive'")).toHaveLength(0);
    expect(x.asks[0].prompt).toContain("问玄武");
    expect(messages[0]).toContain("下一步");
  } finally { await x.close(); }
}, 20_000);

test("两种产品口径都能成立时只问主人一次，不擅自做决定或重派", async () => {
  const question = "同日的文章按发布时间还是按推荐顺序排列？";
  const x = await openShop({ ai: () => question + "\n没提交：等待排序口径" });
  try {
    const { core } = x.b;
    const { brain } = await fauxBrain([
      use("tell_owner", { text: question, reply: "choose", about: "博客排序", choices: ["按发布时间", "按推荐顺序"] }),
      say(""),
    ]);
    core.options.brain = brain;
    await x.b.pass(0);
    await x.ask("调整博客列表排序");
    await x.done();
    await core.idle();
    expect(core.store.all("select text from conversation where how='proactive'")).toEqual([{ text: question }]);
    expect(core.store.all("select id from todos where next_kind='ask_owner'")).toHaveLength(1);
    expect(x.asks).toHaveLength(1);
    expect(x.now()?.phase).not.toBe("delivered");
  } finally { await x.close(); }
});
