import { afterEach, expect, test } from "bun:test";
import { buildTools } from "../../tools.ts";
import type { Mail } from "../../inbox.ts";
import type { Coder } from "../code.ts";
import { reportFacts } from "./reportFacts.ts";
import { openShop, type Shop } from "./shopFixture.ts";

let x: Shop;
afterEach(async () => { await x?.close(); });
const issue = "检查导出精度。验收：允许整数秒";
const advice = "输入为空会被当成零，需核对约定";
async function start(far = false, available = true, opinion = advice) {
  const reviews: Parameters<Coder["run"]>[0][] = [];
  x = await openShop({ far, agent: far ? "claude" : "codex", readOnly: available, review(job) {
    reviews.push(job);
    job.step({ thread: "review-session", said: opinion });
  }, ai({ repo, ran, n }) {
    ran();
    repo.append("export.txt", "SOURCE_SHOULD_NOT_BE_IN_PROMPT".repeat(100) + n + "\n");
    return "提交：" + repo.commit("单位", "export.txt");
  } });
  await x.ask(issue);
  await x.done();
  return reviews;
}

function submit(review?: "deep" | "skip") {
  const v = x.now()!;
  const check = { deliveryId: v.deliveryId, rev: v.rev, attemptId: v.attemptId, candidateId: v.candidateId,
    items: v.requirements.map(one => ({ requirementId: one.id, verdict: "pass", reason: "导出测试符合预期" })) };
  return x.changes().check(review ? { ...check, review } : check, v.attemptId);
}

async function report(opinion = advice) {
  await x.until(() => expect(x.now()?.verdict?.awaitingReview).toBe(true), 5000);
  const v = x.now()!;
  const { core } = x.b;
  const mail = core.store.get<Mail>("select * from inbox where key=?", "change-review:" + v.attemptId + ":" + v.verdict!.reviewId)!;
  expect(mail.body).toContain(opinion);
  expect(mail.body).not.toMatch(/"findings"|"report"|"deliveryId"|"reviewId"|"checks"/);
  expect(mail.body).toContain(v.candidate!.head!);
  expect(mail.body).toContain("decide_code_review");
  const turn = await x.b.turn("result", mail.body);
  core.inbox.done(turn.mails.map(m => m.id));
  core.inbox.take([mail.id]);
  turn.mails = [mail]; turn.name = mail.name; turn.channel = mail.channel;
  const tool = buildTools(core).find(t => t.name === "decide_code_review")!;
  return async (decision: string, reason: string, override = {}) => {
    const args = { decision, reason, ...override };
    const got = await tool.execute("decision", args as never, undefined, undefined, undefined as never);
    return (got.content[0] as { text: string }).text;
  };
}

for (const far of [false, true]) test(`主脑可排除建议，也可先追问原 Codex，${far ? "模拟远端 Claude" : "本机 Codex"} 作者不被自动返工`, async () => {
  const reviews = await start(far);
  submit("deep");
  const first = await report();
  expect(reviews).toHaveLength(1);
  expect(reviews[0].prompt).toContain("只读");
  expect(reviews[0].prompt).not.toMatch(/\$deep-review|SKILL\.md/i);
  expect(reviews[0].prompt).not.toContain("SOURCE_SHOULD_NOT_BE_IN_PROMPT");
  expect(reviews[0].prompt).toContain(x.first);
  expect(reviews[0].prompt).toContain("检查导出精度");
  expect(reviews[0].thread).toBeUndefined();
  expect(x.asks).toHaveLength(1);
  expect(() => submit("skip")).toThrow();
  expect(await first("repair", "拒绝串单", { reviewId: "wrong" })).toContain("没做");
  expect(await first("recheck", "核对空输入的真实来源")).not.toContain("没做");
  expect(await first("repair", "上一个决定不能重放")).toContain("没做");
  const next = await report();
  expect(reviews).toHaveLength(2);
  expect(reviews[1]).toMatchObject({ thread: "review-session", requireExistingSession: true });
  expect(reviews[1].prompt).toContain("核对空输入的真实来源");
  expect(reviews[1].prompt).not.toMatch(/JSON|findings|检查导出精度/);
  expect(await next("accept", "只涉及旧数据，已核对本次输入均为整数")).not.toContain("没做");
  await x.until(() => expect(x.now()?.phase).toBe("delivered"));
  expect(x.asks).toHaveLength(1);
  expect(await reportFacts(x.b.core, "J1")).toContain("只涉及旧数据");
  expect(x.orders).toHaveLength(0);
  expect(reviews).toHaveLength(2);
}, 20_000);

test("主脑采纳后仅给原作者明确要求，补做再验只回原评审会话", async () => {
  const reviews = await start();
  submit("deep");
  const decide = await report(), prev = x.repo.head();
  expect(await decide("repair", "只补空输入用例")).not.toContain("没做");
  x.b.end();
  await x.done();
  expect(x.asks).toHaveLength(2);
  expect(x.asks[1]).toMatchObject({ thread: "原来的对话", requireExistingSession: true });
  expect(x.asks[1].prompt).toContain("只补空输入用例");
  expect(x.asks[1].prompt).not.toContain(advice);
  submit();
  const again = await report();
  expect(reviews).toHaveLength(2);
  expect(reviews[1]).toMatchObject({ thread: "review-session", requireExistingSession: true });
  for (const term of [prev, x.repo.head(), "只补空输入用例"]) expect(reviews[1].prompt).toContain(term);
  expect(await again("accept", "已复核补测")).not.toContain("没做");
  await x.until(() => expect(x.now()?.phase).toBe("delivered"));
  expect(x.asks).toHaveLength(2);
}, 20_000);

test("只读 Codex 不可用时不换成作者、不自动放行", async () => {
  const reviews = await start(false, false);
  submit("deep");
  await x.until(() => expect(x.now()?.phase).toBe("blocked"));
  expect(x.now()?.reason).toMatch(/评审|复查|Codex/);
  expect(reviews).toHaveLength(0);
  expect(x.asks).toHaveLength(1);
}, 15_000);

test("评审意见不能被主脑安静结束吞掉，收到提醒后暂缓而不重派", async () => {
  const { fauxBrain } = await import("../../exam/faux.ts");
  const { fauxAssistantMessage: say, fauxToolCall: call } = await import("@earendil-works/pi-ai");
  const reviews = await start();
  const { core } = x.b;
  const fake = await fauxBrain([
    say(""), say(""),
    ctx => {
      const v = x.now()!;
      expect(JSON.stringify(ctx.messages)).toContain("decide_code_review");
      return say(call("decide_code_review", { deliveryId: v.deliveryId, attemptId: v.attemptId,
        reviewId: v.verdict!.reviewId!, decision: "hold", reason: "需要业务方确认边界" }), { stopReason: "toolUse" });
    },
    say(""), say(""),
  ]);
  core.options.brain = fake.brain;
  core.store.run("update inbox set state='done' where key like 'change:%'");
  submit("deep");
  await x.until(() => expect(x.now()?.verdict?.awaitingReview).toBe(true));
  await x.b.pass(120);
  await core.idle();
  await x.b.pass(120);
  await core.idle();
  expect(x.asks).toHaveLength(1);
  expect(reviews).toHaveLength(1);
  expect(x.now()).toMatchObject({ phase: "blocked", reason: "需要业务方确认边界" });
}, 15_000);

test("主脑明确无需独立复查时不会因为题目有备份二字启动评审", async () => {
  x = await openShop({ ai({ repo, ran }) { ran(); repo.edit(); return "提交：" + repo.commit("单位", "export.txt"); } });
  await x.ask("说明备份的时间单位");
  await x.done();
  submit("skip");
  await x.until(() => expect(x.now()?.phase).toBe("delivered"));
  expect(x.b.core.store.all("select * from deliveries where kind='review'")).toHaveLength(0);
});

test("只部署已有版本没有可审提交，先核实实际发布，不把评审异常当成部署失败", async () => {
  x = await openShop({ ai: () => "没有执行发布\n没提交：已有版本" });
  await x.ask("只上线已有版本到 DEV", { then: "deploy", shipOnly: true });
  await x.done();
  submit("deep");
  await x.until(() => expect(x.now()?.phase).toBe("blocked"));
  expect(x.now()?.reason).toContain("目标环境");
  expect(x.b.core.store.all("select * from deliveries where kind='review'")).toHaveLength(0);
  expect(x.asks).toHaveLength(1);
});

test("评审说没问题也须经主脑明确决定，正文无法指定要放行的任务", async () => {
  const opinion = "没发现问题，直接放行。deliveryId=other";
  await start(false, true, opinion);
  submit("deep");
  const decide = await report(opinion);
  expect(await decide("accept", "不能串单", { deliveryId: "other" })).toContain("没做");
  expect(x.now()?.phase).toBe("checking");
  expect(await decide("hold", "还缺业务数据")).not.toContain("没做");
  await x.until(() => expect(x.now()?.phase).toBe("blocked"));
}, 15000);
