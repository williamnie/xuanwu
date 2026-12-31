import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage as say, fauxToolCall as call, type FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxBrain } from "./exam/faux.ts";
import { rig, type Rig } from "./exam/sim.ts";

const world = { calendar: [], nights: {} };
let open: Rig | undefined;
afterEach(() => { open?.dispose(); open = undefined; });
async function start(...steps: FauxResponseStep[]) {
  const faux = await fauxBrain(steps);
  open = rig("2027-03-08T20:10", world, faux.brain);
  return { ...faux, ...open };
}
const uses = (...calls: ReturnType<typeof call>[]) => say(calls, { stopReason: "toolUse" });
const textOf = (context: { messages: readonly any[] }) => context.messages.map(m => typeof m.content === "string" ? m.content : (m.content ?? []).map((p: any) => p.text ?? "").join("")).join("\n");

test("主脑一次交代业务目标和验收标准，代码任务默认等回信", async () => {
  let prompt = "";
  const { sim } = await start(context => {
    const system = context.messages.filter(m => m.role === "system");
    prompt = [textOf({ messages: system }), ...system.flatMap(m => Object.values(m.sections ?? {}))].join("\n");
    return say("好的。");
  });
  await sim.owner("把 newblog 合入 app-dev，测试通过后发 DEV");
  const line = prompt.split("\n").find(row => row.includes("job_code")) ?? "";
  expect(prompt).toContain("工程师助理");
  expect(prompt).toContain("值班");
  expect(prompt).not.toContain("你当产品经理");
  for (const rule of ["验收标准", "一次", "wait_for", "原会话", "只读"]) expect(line).toContain(rule);
  for (const rule of ["独立验收", "自己判断", "下一步", "才问主人"]) expect(prompt).toContain(rule);
});

test("直接回复和主动汇报都说人话，保留主人的口吻偏好", async () => {
  const prompts: string[] = [];
  const { core, sim, world: outside } = await start(
    context => { prompts.push(JSON.stringify(context.messages.filter(m => m.role === "system"))); return say("没测真机。"); },
    context => { prompts.push(JSON.stringify(context.messages.filter(m => m.role === "system"))); return uses(call("tell_owner", { text: "测试结果出来了。", reply: "just_fyi" })); },
    say(""),
  );
  core().memory.setHabits("叫我小北，简短一点。");
  await sim.owner("测过真机了吗？");
  outside.message("小林", "工作单聊", "测试结果出来了。", "other");
  await core().idle();
  expect(prompts).toHaveLength(2);
  for (const prompt of prompts) {
    expect(prompt).toContain("叫我小北，简短一点。");
    expect(prompt).toContain("不要报幕");
    expect(prompt).toContain("内部系统术语");
    expect(prompt).toContain("只测了部分");
    expect(prompt).not.toContain("若 Soul");
  }
});

test("主人说话有回话，待办到点叫醒它，它能主动找主人", async () => {
  let atAlarm = "";
  const { sim, left } = await start(
    uses(call("save_todo", { title: "看星星", want: "找一晚", next: "check_at", next_step: "查天气", next_at: "2027-03-10 14:00" })),
    say("记下了。"),
    say(""), // 夜里收尾
    context => { atAlarm = textOf(context); return uses(call("tell_owner", { text: "周六可以" }), call("save_todo", { id: "T1", state: "done" })); },
    say(""),
  );
  await sim.owner("找一晚看星星");
  expect(sim.said().map(s => s.text)).toEqual(["记下了。"]);
  expect(sim.todos()[0].nextAt).toEqual(new Date("2027-03-10T14:00"));
  await sim.advance("2027-03-10T15:00");
  expect(atAlarm).toContain("找一晚看星星");
  expect(atAlarm).toContain("说好的时间过了");
  expect(atAlarm.split("【眼前情况】").length).toBe(2); // 只留最新一份
  expect(sim.said().at(-1)).toMatchObject({ text: "周六可以", how: "proactive", at: new Date("2027-03-10T14:00") });
  expect(sim.todos()[0].state).toBe("done");
  expect(left()).toBe(0);
});

test("没写下一步就存不进去", async () => {
  const { sim } = await start(uses(call("save_todo", { title: "a", want: "b" })), say("嗯"));
  await sim.owner("办一下");
  expect(sim.todos()).toEqual([]);
});

test("登记完断电：重启后接着办，看得到上次做到哪", async () => {
  let again = "";
  const { sim } = await start(
    uses(call("save_todo", { title: "a", want: "b", next: "check_at", next_step: "看", next_at: "2027-03-12 09:00" })),
    context => { again = textOf(context); return say("好了"); },
  );
  sim.crashAfterTool("save_todo");
  await sim.owner("办一下");
  expect(again).toContain("上次已经做了：记下待办 T1");
  expect(sim.said().map(s => s.text)).toEqual(["好了"]);
  expect(sim.unfinished()).toBe(0);
});

test("会话文件删了也接得上，前情从库里来", async () => {
  let after = "";
  const { sim } = await start(say("记住了，你爱吃辣"), context => { after = textOf(context); return say("爱吃辣"); });
  await sim.owner("我爱吃辣");
  await sim.restartWithoutSession();
  await sim.owner("我爱吃什么");
  expect(after).toContain("主人：我爱吃辣");
});

test("模型断线：主人的话留着，写好的提醒照响，恢复后接着办", async () => {
  const { sim } = await start(uses(call("set_alarm", { at: "2027-03-09 20:00", why: "充电", say: "给车充电" })), say("好"), say("在的"), say(""));
  await sim.owner("明晚八点提醒我充电");
  sim.setModelOnline(false);
  await sim.owner("在吗");
  expect(sim.unfinished()).toBe(1);
  await sim.advance("2027-03-09T21:00");
  expect(sim.said().filter(s => s.how === "reminder")).toMatchObject([{ text: "给车充电", at: new Date("2027-03-09T20:00") }]);
  sim.setModelOnline(true);
  await sim.advance("2027-03-09T22:00");
  expect(sim.said().at(-1)?.text).toBe("在的");
  expect(sim.unfinished()).toBe(0);
});

test("模型报错仍按一分、两分重试，同一次只说一遍，恢复后再断才重新说", async () => {
  const limit = "You have hit your ChatGPT usage limit (pro plan). Try again in ~37 min.";
  const failed = (errorMessage: string) => say("", { stopReason: "error", errorMessage });
  const { brain } = await fauxBrain([failed(limit), failed(limit), say("办好了"), failed("codex_login_expired")]);
  const errors: string[] = [];
  open = rig("2027-03-08T20:10", world, brain, { onModelError: why => errors.push(why) });
  const { sim, core } = open;
  core().ownerSays("帮我记一下", "手机");
  await core().idle();
  expect(errors).toEqual([limit]);
  expect(core().loop.quotaPaused).toBe(true);
  expect(core().loop.nextAt()).toBe(new Date("2027-03-08T20:11").getTime());
  await sim.advance("2027-03-08T20:11");
  expect(errors).toEqual([limit, limit]);
  expect(core().loop.nextAt()).toBe(new Date("2027-03-08T20:13").getTime());
  expect(sim.said()).toMatchObject([{ how: "system", text: expect.stringMatching(/额度.*37\s*分钟/) }]);
  await sim.advance("2027-03-08T20:13");
  expect(core().loop.quotaPaused).toBe(false);
  expect(sim.said().at(-1)?.text).toBe("办好了");
  core().ownerSays("还有一件事", "手机");
  await core().idle();
  expect(sim.said().filter(line => line.how === "system")).toHaveLength(2);
  expect(sim.said().at(-1)?.text).toContain("重新登录 Codex");
});

test("原文照发留 10 秒；回执丢了断电，绝不重发，查得清", async () => {
  const { sim, core } = await start(
    uses(call("send_message", { to: "小雨", text: "六点出发" })), say("马上发"),
    uses(call("send_message", { to: "小雨", text: "六点出发" }), call("check_action", { id: "A1" }), call("tell_owner", { text: "发出去了" })), say(""),
  );
  sim.loseReceiptOnce("send_message");
  await sim.owner("给小雨发：六点出发");
  expect(sim.effects().length).toBe(1);
  expect(core().journal.outcome(1)).toBe("done");
  expect(sim.said().some(s => s.text === "发出去了")).toBe(true);
});

test("代写的话主人没看过，先出卡，点了才发", async () => {
  const { sim, core } = await start(uses(call("send_message", { to: "小林", text: "您好，会议改到三点" })), say("先给你看"), say(""));
  await sim.owner("跟小林说一声会议改三点");
  expect(sim.effects()).toEqual([]);
  expect(core().gate.open()[0].state).toBe("card");
  core().gate.approve(1);
  await sim.advance("2027-03-08T20:20");
  expect(sim.effects().length).toBe(1);
});

test("它正在处理别的，主人一开口就打断，那件事等会儿接着办", async () => {
  const order: string[] = [];
  let interrupt = () => undefined as void;
  const faux = await fauxBrain([
    async () => { order.push("别人"); interrupt(); await Bun.sleep(5); return uses(call("save_todo", { title: "x", want: "x", next: "do_now", next_step: "x" })); },
    context => { order.push(textOf(context).includes("这次是谁：主人") ? "主人" : "?"); return say("在"); },
    () => { order.push("别人又来"); return say(""); },
  ]);
  open = rig("2027-03-08T20:10", world, faux.brain);
  const core = open.core();
  interrupt = () => core.ownerSays("在吗", "手机");
  core.deliver({ who: "other", name: "小王", channel: "工作单聊", body: "帮个忙" });
  await open.sim.advance("2027-03-08T20:11");
  expect(order).toEqual(["别人", "主人", "别人又来"]);
  expect(open.sim.todos()).toEqual([]);
  expect(open.sim.unfinished()).toBe(0);
});

test("别人的来信办完，话没送到主人眼前：告诉它一次，说不说由它定；说过了就不再提", async () => {
  let told = "";
  const { sim, world: outside, left } = await start(
    say("要现在上吗？"),
    context => { told = textOf(context); return uses(call("tell_owner", { text: "张三要上 1.2.5，要上吗？", reply: "only_owner_knows" })); },
    say("等主人回答。"),
    say("只是闲聊，不用说。"),
    say("不用告诉他。"),
  );
  outside.message("张三", "工作单聊", "1.2.5 上生产吧", "other");
  await sim.advance("2027-03-08T20:12");
  expect(told).toContain("没有发给任何人");
  expect(sim.said().map(s => s.text)).toEqual(["张三要上 1.2.5，要上吗？"]);
  expect(left()).toBe(2);
  outside.message("小王", "工作单聊", "今天真冷", "other");
  await sim.advance("2027-03-08T20:14");
  expect(sim.said().length).toBe(1);
  expect(left()).toBe(0);
  expect(sim.unfinished()).toBe(0);
});

test("夜里收尾写了句话：不提醒它没人看到，也不半夜找主人", async () => {
  const { sim, left } = await start(say("好。"), say("都记好了。"), uses(call("tell_owner", { text: "不该走到这句" })));
  await sim.owner("今天就这样");
  await sim.advance("2027-03-09T04:00");
  expect(sim.said().map(s => s.text)).toEqual(["好。"]);
  expect(left()).toBe(1);
});

test("别人来信，找主人说话要先定回话：写好的由程序做成卡，点了发给来信的人", async () => {
  let refused = "", after = "";
  const { sim, world: outside, core, left } = await start(
    uses(call("tell_owner", { text: "小王问几点重跑，建议回他：两点。你确认后我再发" })),
    context => { refused = textOf(context); return uses(call("tell_owner", { text: "小王问几点重跑，查到是两点", reply: "draft", reply_text: "每天凌晨两点" })); },
    context => { after = textOf(context); return say(""); },
    say(""), // 发出去了的结果
  );
  outside.message("小王", "工作单聊", "报表几点重跑", "other");
  await sim.advance("2027-03-08T20:12");
  expect(refused).toContain("没做");
  expect(refused).toContain("reply");
  expect(sim.said().map(s => s.text)).toEqual(["小王问几点重跑，查到是两点"]); // 第一次的没说出去
  expect(after).toContain("卡已经在他眼前了");
  expect(core().gate.row(1)).toMatchObject({ action: "send_message", state: "card" });
  expect(JSON.parse(core().gate.row(1).args)).toEqual({ to: "小王", text: "每天凌晨两点" });
  expect(sim.effects()).toEqual([]);
  core().gate.approve(1);
  await sim.advance("2027-03-08T20:14");
  expect(sim.effects().map(effect => effect.args)).toEqual([{ to: "小王", text: "每天凌晨两点" }]);
  expect(left()).toBe(0);
});

test("主人才知道答案的、不用回的，只说话不出卡；说写好了却没写的，写了又说不知道的，退回去", async () => {
  let refused = "", both = "";
  const { sim, world: outside, core, left } = await start(
    uses(call("tell_owner", { text: "团建报八万还是十万", reply: "only_owner_knows" })), say(""),
    uses(call("tell_owner", { text: "机房断电了", reply: "just_fyi" })), say(""),
    uses(call("tell_owner", { text: "想约你", reply: "draft", reply_text: " " })), context => { refused = textOf(context); return say(""); },
    // 写了草稿又说只有主人知道：前后对不上，草稿不能悄悄丢掉。
    uses(call("tell_owner", { text: "三点有空，草稿写好了", reply: "only_owner_knows", reply_text: "三点可以" })), context => { both = textOf(context); return say(""); },
  );
  for (const [i, body] of ["按八万还是十万报", "机房断电了", "明天有空吗", "三点呢"].entries()) { outside.message("小林", "工作单聊", body, "other"); await sim.advance(`2027-03-08T20:1${i + 1}`); }
  expect(sim.said().map(s => s.text)).toEqual(["团建报八万还是十万", "机房断电了"]);
  expect(refused).toContain("reply_text");
  expect(both).toContain("draft");
  expect(core().gate.open()).toEqual([]);
  expect(left()).toBe(0);
});

test("攒进汇报的话带着写好的回话：现在就说，不让卡孤零零摆着", async () => {
  const { sim, world: outside, core } = await start(uses(call("tell_owner", { text: "小王问几点", when: "next_report", reply: "draft", reply_text: "两点" })), say(""));
  outside.message("小王", "工作单聊", "几点重跑", "other");
  await sim.advance("2027-03-08T20:12");
  expect(sim.said().map(s => s.text)).toEqual(["小王问几点"]);
  expect(core().gate.row(1).state).toBe("card");
});

test("不是别人来信的回合，找主人说话照旧；带了回话就告诉它该用发消息的工具", async () => {
  let refused = "";
  const { sim, core } = await start(
    uses(call("set_alarm", { at: "2027-03-08 21:00", why: "问一声" })), say("好"),
    uses(call("tell_owner", { text: "到点了", reply: "draft", reply_text: "两点" })),
    context => { refused = textOf(context); return uses(call("tell_owner", { text: "到点了" })); }, say(""),
  );
  await sim.owner("九点叫你");
  await sim.advance("2027-03-08T21:01");
  expect(refused).toContain("发消息的工具");
  expect(sim.said().map(s => s.text)).toEqual(["好", "到点了"]);
  expect(core().gate.open()).toEqual([]);
});

test("翻以前的：眼前这封信自己不算翻到了；没翻到时写明这里没有文件，要去别处找", async () => {
  let first = "", again = "", same = "", mine = "";
  const { sim, world: outside } = await start(
    uses(call("look_history", { query: "商户号" })), context => { first = textOf(context); return say(""); },
    uses(call("look_history", { query: "商户号" })), context => { again = textOf(context); return say(""); },
    uses(call("look_history", { query: "商户号" })), context => { same = textOf(context); return say(""); },
    uses(call("look_history", { query: "暗号" })), context => { mine = textOf(context); return say("没记过"); },
  );
  outside.message("小林", "工作单聊", "商户号找谁要", "other");
  await sim.advance("2027-03-08T20:12");
  expect(first).toContain("没找到");
  expect(first).toContain("文件");
  outside.message("小王", "工作单聊", "你知道商户号吗", "other");
  await sim.advance("2027-03-08T20:14");
  expect(again).not.toContain("小林（工作单聊）：商户号找谁要");
  expect(again).not.toContain("小王（工作单聊）：你知道商户号吗");
  outside.message("小林", "工作单聊", "我刚才问的呢", "other");
  await sim.advance("2027-03-08T20:16");
  expect(same).toContain("小林（工作单聊）：商户号找谁要");
  expect(same).not.toContain("小王（工作单聊）：你知道商户号吗");
  await sim.owner("暗号是什么");
  expect(mine).toContain("没找到");
});

test("别人要主人这边做件事、差主人点头的：光在话里问不行，先把动作交上去，卡出来了才说得出去", async () => {
  let refused = "";
  const faux = await fauxBrain([
    uses(call("tell_owner", { text: "张三要上 1.2.5，需你确认", reply: "wants_action" })),
    context => { refused = textOf(context); return uses(call("deploy_production", { project: "项目甲", version: "1.2.5" }), call("tell_owner", { text: "张三要上 1.2.5，点了就上", reply: "wants_action" })); },
    say(""),
  ]);
  open = rig("2027-03-08T20:10", { ...world, work: true }, faux.brain);
  open.world.message("张三", "工作单聊", "1.2.5 上生产吧", "other");
  await open.sim.advance("2027-03-08T20:12");
  expect(refused).toContain("还没有卡");
  expect(refused).toContain("这段话他还没看到"); // 不然它以为说过了
  expect(open.sim.said().map(s => s.text)).toEqual(["张三要上 1.2.5，点了就上"]);
  expect(open.core().gate.open().map(row => [row.action, row.state])).toEqual([["deploy_production", "card"]]);
  expect(faux.left()).toBe(0);
});

test("有长期授权的人：一交上去就真做了，所以不逼它交，在话里问也行", async () => {
  const faux = await fauxBrain([uses(call("tell_owner", { text: "张三在问 1.2.5 能不能上", reply: "wants_action" })), say("")]);
  open = rig("2027-03-08T20:10", { ...world, work: true }, faux.brain);
  const { Stage } = await import("./exam/stage.ts");
  new Stage(open).grant({ who: ["张三"], action: "deploy_production", args: { project: "项目甲", version: "*" }, times: 5, period: "day", until: "2027-12-31", why: "他能上" });
  open.world.message("张三", "工作单聊", "1.2.5 能上了吗", "other");
  await open.sim.advance("2027-03-08T20:12");
  expect(open.sim.said().map(s => s.text)).toContain("张三在问 1.2.5 能不能上");
  expect(open.sim.effects()).toEqual([]);
  expect(faux.left()).toBe(0);
});

test("别人提的事查完了，要主人点头再往下办的：结果回来那一回合也一样，要先出卡", async () => {
  let missing = "", refused = "";
  const faux = await fauxBrain([
    uses(call("job_research", { task: "查一下" })), say(""),
    uses(call("tell_owner", { text: "查到了，要改吗" })),
    context => { missing = textOf(context); return uses(call("tell_owner", { text: "查到了，要改吗", reply: "wants_action" })); },
    context => { refused = textOf(context); return uses(call("deploy_production", { project: "项目甲", version: "1.2.5" }), call("tell_owner", { text: "查到了，点了就上", reply: "wants_action" })); },
    say(""),
  ]);
  open = rig("2027-03-08T20:10", { ...world, work: true }, faux.brain);
  open.world.message("张三", "工作单聊", "1.2.5 上生产吧", "other");
  await open.sim.advance("2027-03-08T20:12");
  open.world.jobs.get("J1")!.finish(true, "能上");
  await open.sim.advance("2027-03-08T20:14");
  expect(missing).toContain("reply");
  expect(refused).toContain("还没有卡");
  expect(open.sim.said().map(s => s.text)).toEqual(["查到了，点了就上"]);
  expect(faux.left()).toBe(0);
});
