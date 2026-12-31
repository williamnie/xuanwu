import { afterEach, expect, test } from "bun:test";
import { Type } from "typebox";
import { fauxAssistantMessage as say, fauxToolCall as call } from "@earendil-works/pi-ai";
import { bench, type Bench } from "./exam/bench.ts";
import { fauxBrain } from "./exam/faux.ts";
import type { ReallyAsked } from "./gate.ts";
import { ANSWERED } from "./turn.ts";
import { subjectsOf } from "./subjects.ts";
import { openShop } from "./packages/delivery/shopFixture.ts";

const task = "把官网更新合入 app-dev，检查通过后发布 DEV，不动正式环境。";
const args = { project: "~/repo", task, then: "deploy" };
let b: Bench | undefined;
afterEach(() => { b?.dispose(); b = undefined; });

for (const [words, resume, shown] of [
  ["补上德语改动后一起发 DEV", false, false],
  ["补齐依赖，全量通过后发 DEV", true, false],
  ["补上德语改动后一起发 DEV", false, true],
] as const) test(`主人选择「${words}」后${shown ? "仍在前台" : "立即切走"}，原任务不等显示或倒计时`, async () => {
  const x = await openShop({ ai: () => "没提交：模拟本地检查结束" });
  try {
    const { core } = x.b;
    await x.b.pass(0);
    const todo = x.b.todo(true, "官网 DEV");
    if (resume) {
      const t = await x.b.turn("owner", "准备发布", { todo });
      core.gate.request("job_code", args, t);
      x.b.end(); await x.b.pass(6);
      await x.accept("unknown", "测试没通过，没发");
      await core.idle();
      core.store.run("update inbox set state='done' where who='result'");
    }
    const t = await x.b.turn("result", "需要选择", { todo, followsUp: true });
    core.todos.save(todo, { next: "ask_owner", next_step: "官网 DEV 怎么安排？", choices: [words, "我自己处理"] }, t);
    x.b.end();
    const choice = subjectsOf(core).rows.find(row => row.subjectKey === "todo:" + todo)!.pending[0];
    const { brain } = await fauxBrain([
      say([call("job_code", { ...args, todo: "T" + todo, ...(resume ? { continue: "J1" } : {}) })], { stopReason: "toolUse" }),
      say("等结果。"), say(""),
    ]);
    core.options.brain = brain;
    x.b.setShown(shown);
    const start = x.b.clock.now(), id = resume ? 2 : 1;
    core.todos.answer(choice.subjectKey, choice.version, { choiceId: choice.choices![0].id }, "网页");
    await Bun.sleep(0);
    await core.idle();
    expect(x.b.state(id)).toBe("done");
    expect(core.store.get("select started_at from jobs where id=?", id)?.started_at).toBe(start);
    await x.until(() => expect(x.asks).toHaveLength(id));
    if (resume) expect(x.asks[1]).toMatchObject({ thread: "原来的对话", requireExistingSession: true });
    x.b.setShown(true);
    await x.b.pass(12 * 60);
    expect(x.asks).toHaveLength(id);
    expect(x.orders).toHaveLength(0);
  } finally { await x.close(); }
}, 20_000);

async function setup(reallyAsked?: ReallyAsked) {
  const started: string[] = [];
  const lab = b = await bench({ reallyAsked, packages: [{ id: "case", actions: [{
    name: "job_code", level: "irreversible", description: "假派单", preview: a => a.task, params: Type.Object({}),
    async run(_, id) { started.push(id); return { ok: true, text: "已登记" }; },
  }] }] });
  lab.setShown(false);
  return { lab, gate: lab.core.gate, started };
}

test("人已在聊天里同意原卡的同一项操作，切走也只登记一次", async () => {
  const { lab, gate, started } = await setup();
  gate.request("job_code", args, await lab.turn("other", "请帮忙部署"));
  expect(lab.state(1)).toBe("card");
  const owner = await lab.turn("owner", "同意，直接开始吧");
  gate.request("job_code", args, owner);
  gate.request("job_code", args, owner);
  await lab.settle();
  expect(lab.state(1)).toBe("void");
  expect(started).toEqual(["A2"]);
  lab.end();
  await lab.reboot(12 * 60);
  expect(started).toEqual(["A2"]);
});

test("明确交代立即发布到同一环境，无须先打开窗口", async () => {
  const { lab, gate, started } = await setup();
  const t = await lab.turn("owner", "同意，直接发 DEV");
  gate.request("job_code", args, t);
  gate.request("job_code", { ...args, project: "~/another" }, t);
  await lab.settle();
  expect(started).toEqual(["A1"]);
  expect(gate.row(1).shown_at).toBeNull();
  expect(lab.state(2)).toBe("counting");
});

test("倒计时被主人打断后，明确同意原单，放行也不再等窗口", async () => {
  const { lab, gate, started } = await setup();
  gate.request("job_code", args, await lab.turn("owner", "办这件"));
  expect(gate.row(1).due_at).toBeNull();
  const t = await lab.turn("owner", "同意，继续吧");
  expect(gate.row(1).held).toBe(1);
  gate.release(1, t);
  await lab.settle();
  expect(started).toEqual(["A1"]);
  expect(gate.row(1).shown_at).toBeNull();
  gate.request("job_code", args, t);
  lab.end();
  lab.setShown(true);
  await lab.pass(0); await lab.pass(10);
  expect(started).toEqual(["A1"]);
});

test("按住后用原参数重交也只留一单，不能再放行一遍", async () => {
  const { lab, gate, started } = await setup();
  gate.request("job_code", args, await lab.turn("owner", "办这件"));
  const reply = await lab.turn("owner", "同意");
  gate.request("job_code", args, reply);
  gate.request("job_code", args, reply);
  await lab.settle();
  expect(started).toHaveLength(1);
  expect(lab.core.store.all("select id from grants where state in ('counting','card')")).toHaveLength(0);
});

test("待确认的是官网，不能用同一环境的答复去另一个项目开工", async () => {
  const { lab, gate, started } = await setup();
  gate.request("job_code", args, await lab.turn("other", "官网发 DEV"));
  gate.request("job_code", { ...args, project: "~/another" }, await lab.turn("owner", "同意，直接发 DEV"));
  await lab.settle();
  expect(started).toEqual([]);
  expect(lab.state(1)).toBe("card");
});

test("明确选择部署到 DEV 环境，允许环境名和中文之间有空格", async () => {
  const { lab, gate, started } = await setup();
  gate.request("job_code", args, await lab.turn("owner", "确认，直接部署到 DEV 环境"));
  await lab.settle();
  expect(started).toEqual(["A1"]);
});

test("主人只回答同意，要能对应这次待办明确问到的动作和环境", async () => {
  const { lab, gate, started } = await setup();
  for (const question of ["是否立即部署到 DEV 环境？", "是否部署到正式环境？", "只补依赖吗？", "现在发 DEV 还是明天发？"]) {
    const t = await lab.turn("owner", "同意", { todo: lab.todo(true) });
    t.mails[0].note = ANSWERED + " T" + t.todo + " 的这个问题：" + question;
    gate.request("job_code", args, t);
  }
  await lab.settle();
  expect(started).toEqual(["A1"]);
});

test("问能不能发、要求先检查，或者没有说清楚放行哪张卡，都要等", async () => {
  const { lab, gate, started } = await setup();
  for (const words of ["可以发 DEV吗", "可以发布 DEV么", "同意，发布 DEV前先看一下", "同意，发 DEV之前等我"]) {
    gate.request("job_code", args, await lab.turn("owner", words, { todo: lab.todo(true) }));
  }
  gate.request("job_code", args, await lab.turn("other", "官网发 DEV"));
  gate.request("job_code", { ...args, project: "~/another" }, await lab.turn("other", "发 DEV"));
  gate.request("job_code", args, await lab.turn("owner", "同意"));
  await lab.settle();
  expect(started).toEqual([]);
});

test("只同意推送就直接派推送，不能把同一句话用来批准上线", async () => {
  const { lab, gate, started } = await setup();
  const t = await lab.turn("owner", "同意，直接推送");
  gate.request("job_code", { ...args, task: "把改好的内容推送到 app-dev", then: "push" }, t);
  gate.request("job_code", args, t);
  await lab.settle();
  expect(started).toEqual(["A1"]);
  expect(lab.state(2)).toBe("counting");
});

test("明确同意也只管当前这一单，不能换环境、换项目、拿不相干的待办或定时单直接开工", async () => {
  const { lab, gate, started } = await setup();
  const active = lab.todo(true), other = lab.todo(true);
  const t = await lab.turn("owner", "同意，直接发 DEV", { todo: active });
  t.mails[0].note = ANSWERED + " T1 的这个问题：官网发 DEV 吗？";
  gate.request("job_code", { ...args, task: "部署正式环境" }, t);
  gate.request("job_code", args, t, { todo: other });
  gate.request("job_code", { ...args, task: "更新后发 DEV" }, t, { condition: "等人确认" });
  gate.request("job_code", { ...args, task: "发 DEV，先问我再上线" }, t, { ask: "单独确认" });
  gate.request("job_code", args, await lab.turn("other", "请帮我发 DEV"));
  gate.request("job_code", { ...args, project: "~/different" }, await lab.turn("owner", "同意，直接开始吧"));
  await lab.settle();
  expect(started).toEqual([]);
});

test("否定、问句、转述、只复测或目标不符，不能借主人答复直接上线", async () => {
  const { lab, gate, started } = await setup();
  for (const words of ["我自己处理", "只补依赖和复测，先不发", "别发 DEV", "能发 DEV 吗？", "孟浩说发 DEV", "先问我再发 DEV", "发正式环境", "明天发 DEV", "办这件"]) {
    const t = await lab.turn("owner", words, { todo: lab.todo(true) });
    t.mails[0].note = ANSWERED + " T1 的这个问题：发 DEV 吗？";
    gate.request("job_code", args, t);
  }
  gate.request("job_code", args, await lab.turn("result", "同意，直接发 DEV", { followsUp: true }));
  gate.request("job_code", args, await lab.turn("other", "同意，直接发 DEV"));
  await lab.settle();
  expect(started).toEqual([]);
});

test("即使同意，也等核对成功；核对未过照旧出卡，按住、取消和定时均不抢跑", async () => {
  let answer = Promise.withResolvers<boolean>();
  const { lab, gate, started } = await setup(() => answer.promise);
  gate.request("job_code", args, await lab.turn("owner", "同意，直接发 DEV"));
  expect(started).toEqual([]);
  answer.resolve(true); await Promise.all(gate.checking); await lab.settle();
  expect(started).toEqual(["A1"]);
  answer = Promise.withResolvers<boolean>();
  gate.request("job_code", { ...args, task: task + "第二次" }, await lab.turn("owner", "同意，直接发 DEV"));
  answer.resolve(false); await Promise.all(gate.checking);
  expect(lab.state(2)).toBe("card");
  answer = Promise.withResolvers<boolean>();
  gate.request("job_code", { ...args, task: task + "第三次" }, await lab.turn("owner", "同意，直接发 DEV"));
  gate.ownerSpoke();
  answer.resolve(true); await Promise.all(gate.checking);
  expect(gate.row(3).held).toBe(1);
  gate.cancel(3, "改主意");
  gate.request("job_code", args, await lab.turn("owner", "同意，直接发 DEV"), { runAt: lab.clock.now() + 60_000 });
  await Promise.all(gate.checking);
  await lab.pass(10);
  expect(lab.state(4)).toBe("waiting");
  expect(started).toEqual(["A1"]);
});
