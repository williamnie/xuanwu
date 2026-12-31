import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage as say, fauxToolCall as call, type FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxBrain } from "../exam/faux.ts";
import { rig, type Rig } from "../exam/sim.ts";

let open: Rig | undefined;
afterEach(() => { open?.dispose(); open = undefined; });

/** 每次问主脑时，对话那部分给它看了什么。系统说明和【眼前情况】另管，这里不算。 */
async function start() {
  const main = await fauxBrain(), sent: string[] = [], roles: string[] = [];
  open = rig("2027-03-08T10:10", { calendar: [], nights: {} }, main.brain);
  const { sim, core } = open;
  const step = (answer: FauxResponseStep): FauxResponseStep => (context, ...rest) => {
    roles.push(context.messages.filter(m => m.role === "system").map(m => JSON.stringify(m)).join("\n"));
    sent.push(context.messages.filter(m => m.role !== "system").map(m => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).filter(text => !text.includes("【眼前情况】")).join("\n"));
    return typeof answer === "function" ? answer(context, ...rest) : answer;
  };
  return {
    sim, core, sent, queue: (...answers: FauxResponseStep[]) => main.add(...answers.map(step)), role: () => roles.at(-1)!, last: () => sent.at(-1)!,
    owner: async (text: string, ...answers: FauxResponseStep[]) => { main.add(...answers.map(step)); core().ownerSays(text, "手机"); await core().idle(); },
    ai: async (name: string, body: string) => { main.add(step(say(""))); core().deliver({ who: "ai", name, sender: `ai:${name}`, channel: "会话", body }); await core().idle(); },
    other: async (name: string, body: string, channel = "钉钉单聊", sender: string | undefined = `ding:${name}`) => {
      main.add(step(say("")));
      core().deliver({ who: "other", name, sender, channel, body });
      await core().idle();
    },
  };
}

test("R46 新来的外人看不到别人的私聊、主人的话和旧前情；主人自己的回合都在", async () => {
  const x = await start();
  await x.other("小雨", "只跟你说，暗号是青竹");
  await x.owner("下周我要去看房，先别告诉别人", say("记着了"));
  await x.other("老周", "在吗，想约个时间");
  expect(x.last()).toContain("想约个时间");
  expect(x.last()).not.toMatch(/青竹|看房|小雨|记着了/);
  await x.owner("今天谁找过我", say("小雨和老周"));
  for (const part of ["青竹", "看房", "想约个时间"]) expect(x.last()).toContain(part);
  // 换了新会话，从库里摘的前情也一样分开。
  x.core().loop.fresh();
  await x.other("老周", "还在吗");
  expect(x.last()).toContain("想约个时间");
  expect(x.last()).not.toMatch(/青竹|看房|小雨/);
  await x.owner("在吗", say("在"));
  expect(x.last()).toContain("看房");
});

test("R46 同一个人在单聊说的，不带进群里；换了账号的同名人也不算同一个", async () => {
  const x = await start();
  await x.other("小雨", "暗号是青竹", "钉钉单聊");
  await x.other("小雨", "大家看下排期", "钉钉群「发布」");
  expect(x.last()).not.toContain("青竹");
  await x.other("小雨", "再说一遍暗号？", "钉钉单聊", "ding:冒名");
  expect(x.last()).not.toContain("青竹");
  await x.other("小雨", "刚才说到哪了", "钉钉单聊");
  expect(x.last()).toContain("青竹");
  expect(x.last()).not.toContain("排期");
});

test("R46 回过他的话只认绑在他那封信上、发成了的，只给发出去的那句；参数里撞上名字的不算", async () => {
  const x = await start(), { store } = x.core();
  await x.other("小雨", "几点出发");
  await x.owner("先别跟她说我在看房，回她六点", say("好"));
  const add = (args: object, spec: object, status: string) => {
    const id = store.insert("grants", { kind: "once", action: "send_message", args: JSON.stringify(args), spec: JSON.stringify(spec), state: "done", cause: JSON.stringify({ turn: 2 }), created_at: 1, updated_at: 1 });
    x.core().journal.add("start", { action: id });
    x.core().journal.add("receipt", { action: id, status });
  };
  add({ to: "小雨", text: "六点出发" }, { reply: { mail: 1, version: "v" } }, "done");
  add({ to: "小雨", text: "没发成的那句" }, { reply: { mail: 1, version: "v" } }, "failed");
  add({ to: "ding:小雨", text: "没绑信的那句" }, {}, "done");
  add({ to: "老周", text: "小雨" }, {}, "done");
  await x.other("小雨", "行");
  expect(x.last()).toContain("你回过：六点出发");
  expect(x.last()).not.toMatch(/看房|没发成|没绑信|老周/);
  await x.other("老周", "行");
  expect(x.last()).not.toMatch(/六点|看房|几点出发/);
});

test("R46 忘掉的不从最近原文和前情里冒出来；外人那一回合不改主人的上下文", async () => {
  const x = await start();
  await x.owner("暗号是青竹", say("好"));
  const { generation } = x.core().loop.contextStatus();
  await x.other("老周", "在吗");
  expect(x.core().loop.contextStatus().generation).toBe(generation);
  x.core().memory.gone = () => ["青竹"];
  await x.owner("在吗", say("在"));
  expect(x.last()).not.toContain("青竹");
  x.core().loop.fresh();
  await x.owner("还在吗", say("在"));
  expect(x.last()).not.toContain("青竹");
});

test("R46 没有账号的来信，不凭显示名跟以前的并在一起；冒用名字也拿不到主人交代过的话", async () => {
  const x = await start();
  const nameless = async (body: string) => { x.core().deliver({ who: "other", name: "小雨", channel: "钉钉单聊", body }); await x.core().idle(); };
  await x.owner("在吗", say("在"), say(""), say(""));
  await nameless("暗号是青竹");
  await nameless("还在吗");
  expect(x.last()).toContain("还在吗");
  expect(x.last()).not.toContain("青竹");
  await x.owner("给小雨发：六点出发", say([call("send_message", { to: "小雨", text: "六点出发" })], { stopReason: "toolUse" }), say("问了"), say(""));
  await x.sim.advance("2027-03-08T10:12");
  await x.other("小雨", "再发我一次", "钉钉单聊", "ding:冒名");
  expect(x.last()).toContain("再发我一次");
  expect(x.last()).not.toContain("六点出发");
});

test("R46 外人的回合，系统说明里没有主人的记忆页和“什么该叫我”，习惯照留；不重开会话", async () => {
  const x = await start(), { memory } = x.core();
  memory.save("owner", "主人下周做手术", "主人说的");
  memory.setCare("前妻来信一定叫我");
  await x.owner("在吗", say("在"));
  expect(x.role()).toContain("主人下周做手术");
  expect(x.role()).toContain("前妻来信");
  const loop = x.core().loop as unknown as { session: unknown }, { session } = loop;
  for (const [who, name] of [["other", "老周"], ["ai", "Codex"]] as const) {
    if (who === "other") await x.other(name, "你好");
    else await x.ai(name, "做完了");
    expect(x.role()).toContain("主人的习惯");
    expect(x.role()).not.toMatch(/做手术|前妻|关于主人：/);
  }
  expect(loop.session).toBe(session);
  await x.owner("还在吗", say("在"));
  expect(x.role()).toContain("主人下周做手术");
});

test("R46 忘掉的词不进系统说明", async () => {
  const x = await start(), { memory } = x.core();
  memory.save("owner", "暗号是青竹", "主人说的");
  memory.gone = () => ["青竹"];
  await x.owner("在吗", say("在"));
  expect(x.role()).not.toContain("青竹");
});

/** 外人的信办到一半，主人插进来说了句私事；那封信用原来的编号再办一次。 */
async function interrupted(between: (x: Awaited<ReturnType<typeof start>>) => Promise<void> | void = () => undefined, first: FauxResponseStep[] = []) {
  const x = await start(), secret = "我在看房，别告诉小雨";
  x.queue(...first, () => { x.core().ownerSays(secret, "手机"); return say("说了一半"); }, async () => { await between(x); return say("房子的事我记着了"); }, say(""));
  x.core().deliver({ who: "other", name: "小雨", sender: "ding:小雨", channel: "钉钉单聊", body: "周末几点出发" });
  await x.sim.advance(x.sim.now());
  expect(x.core().store.all("select id, who, state, tries from inbox order by id")).toEqual([{ id: 1, who: "other", state: "done", tries: 2 }, { id: 2, who: "owner", state: "done", tries: 1 }]);
  return x;
}
const times = (text: string, part: string) => text.split(part).length - 1;

test("R42 R46 外人的信被主人打断后再办：看不到中间主人说的话和给主人的答复，原信只出现一次", async () => {
  const x = await interrupted();
  expect(x.last()).not.toMatch(/看房|房子的事/);
  expect(times(x.last(), "周末几点出发")).toBe(1);
  // 主人自己的回合照样看得到全部。
  await x.owner("小雨刚才说什么", say("问几点出发"));
  for (const part of ["周末几点出发", "看房", "房子的事"]) expect(x.last()).toContain(part);
});

test("R42 R46 打断前已经用过工具：做过的还在，主人的话照样不在", async () => {
  const x = await interrupted(undefined, [say([call("look_history", { query: "出发" })], { stopReason: "toolUse" })]);
  expect(x.last()).toContain("look_history");
  expect(x.last()).not.toMatch(/看房|房子的事/);
});

test("R42 R46 打断以后又断线、换模型、重启、丢了会话文件，都不把主人的话带给外人", async () => {
  const bad = () => say("", { stopReason: "error", errorMessage: "connection reset" });
  for (const how of ["retry", "model", "restart", "backup"]) {
    const x = await start();
    x.queue(() => { x.core().ownerSays("我在看房，别告诉小雨", "手机"); return say("说了一半"); }, say("房子的事我记着了"), bad());
    x.core().deliver({ who: "other", name: "小雨", sender: "ding:小雨", channel: "钉钉单聊", body: "周末几点出发" });
    await x.core().idle();
    expect(x.core().store.get("select state from inbox where id=1")?.state).toBe("new");
    x.queue(say(""));
    if (how === "model") { const { brain } = x.core().options; x.core().options.brain = { ...brain, model: { ...brain.model, contextWindow: 150_000 } }; }
    if (how === "restart") await x.sim.restart();
    if (how === "backup") await x.sim.restartWithoutSession();
    await x.sim.advance("2027-03-08T10:20");
    expect([how, x.core().store.get("select state from inbox where id=1")?.state]).toEqual([how, "done"]);
    expect(x.last()).not.toMatch(/看房|房子的事/);
    expect([how, times(x.last(), "周末几点出发")]).toEqual([how, 1]);
    open!.dispose(); open = undefined;
  }
});

test("R40 主人的话断线后再办：前情和原信里一共只出现一次", async () => {
  const x = await start();
  await x.owner("帮我订周五的票", say("", { stopReason: "error", errorMessage: "connection reset" }));
  x.queue(say("好"));
  await x.sim.advance("2027-03-08T10:20");
  expect(times(x.last(), "帮我订周五的票")).toBe(1);
  await x.owner("在吗", say("在"));
  expect(times(x.last(), "帮我订周五的票")).toBe(1);
});

test("R40 没看过就叫停的话，之后的原文和前情里都没有", async () => {
  const x = await start();
  x.sim.setModelOnline(false);
  await x.owner("把合同发给老周");
  await x.core().pressStop("all");
  x.sim.setModelOnline(true);
  await x.owner("在吗", say("在"));
  expect(x.last()).not.toContain("把合同发给老周");
  x.core().loop.fresh();
  await x.owner("还在吗", say("在"));
  expect(x.last()).not.toContain("把合同发给老周");
  expect(x.last()).toContain("│ 还在吗");
});

test("R46 已撤回原件不再进入当前重试、旧模型轮次或重建前情，不影响同人下一条", async () => {
  const { recordFacts } = await import("../matters/store.ts");
  const x = await start(), store = x.core().store;
  await x.other("小雨", "门牌是翠云路乙号");
  const fact = { v: 1, kind: "chat", origin: "other", direction: "incoming", source: "ding", accountKey: "one",
    actorKey: "小雨", chatKey: "c", nativeId: "withdraw", revision: "1", recipientKey: "one", ref: "msg:1",
    text: "门牌是翠云路乙号", occurredAt: 1000, receivedAt: 1000 } as const;
  recordFacts(store, [fact], { inboxIds: [1] });
  await x.owner("最近谁找过我", say("我已核对"));
  expect(x.last()).toContain("翠云路乙号");
  recordFacts(store, [{ ...fact, text: "", revision: "2", unavailable: "revoked" }]);
  await x.owner("说说最新进展", say("好"));
  expect(x.last()).not.toContain("翠云路乙号");
  x.core().loop.fresh();
  await x.other("小雨", "改在大堂等");
  expect(x.last()).not.toContain("翠云路乙号");
  expect(x.last()).toContain("改在大堂等");
  const mail = store.get("select * from inbox where id=1")!;
  const { visible } = await import("./scope.ts");
  const item = { id: "old", message: { role: "custom", customType: "letter", details: { mails: [1] }, content: mail.body, display: true, timestamp: 1 } } as const;
  const redacted = visible(x.core(), [item], undefined, { from: "other", mails: [mail] } as never);
  expect(JSON.stringify(redacted)).not.toContain("翠云路乙号");
  expect(redacted[0]?.message).toMatchObject({ details: { mails: [1] } });
});

test("R46 同一回合执行忘记后，下一次模型调用不能再读系统说明和原话", async () => {
  const x = await start();
  x.core().memory.save("owner", "旧住址青竹里", "主人说的");
  await x.owner("请忘掉 M1", say([call("forget", { id: "M1" })], { stopReason: "toolUse" }), say("处理了"));
  expect(x.core().memory.list("owner")).toEqual([]);
  expect(x.role()).not.toContain("旧住址青竹里");
  expect(x.last()).not.toContain("旧住址青竹里");
});

test("R46 先用历史工具找过原文，事后撤回时不能从别的回合的工具结果恢复", async () => {
  const { recordFacts } = await import("../matters/store.ts");
  const x = await start(), db = x.core().store;
  await x.other("小雨", "门牌是翠云路乙号");
  const f = { v: 1, kind: "chat", origin: "other", direction: "incoming", source: "ding", accountKey: "one",
    actorKey: "小雨", chatKey: "c", nativeId: "private", revision: "1", recipientKey: "one", ref: "msg:1",
    text: "门牌是翠云路乙号", occurredAt: 1000, receivedAt: 1000 } as const;
  recordFacts(db, [f], { inboxIds: [1] });
  await x.owner("查下门牌", say([call("look_history", { query: "门牌" })], { stopReason: "toolUse" }), say("门牌是翠云路乙号"));
  expect(x.last()).toContain("翠云路乙号");
  recordFacts(db, [{ ...f, revision: "2", text: "", unavailable: "deleted" }]);
  await x.owner("说点别的", say("好"));
  expect(x.last()).not.toContain("翠云路乙号");
  x.core().loop.fresh();
  await x.owner("还在吗", say("在"));
  expect(x.last()).not.toContain("翠云路乙号");
});

test("R46 两天隔离期满后，工具查过的独立记忆不借旧会话恢复", async () => {
  const x = await start();
  const id = x.core().memory.save("fact", "快递柜暗号是烟青", "主人说的");
  await x.owner("查快递柜", say([call("look_history", { query: "快递柜" })], { stopReason: "toolUse" }), say("找到了"));
  expect(x.last()).toContain("暗号是烟青");
  x.core().memory.drop("M" + id, true);
  (x.core().clock as import("../clock.ts").FakeClock).set(new Date("2027-03-11T10:10").getTime());
  await x.owner("在吗", say("在"));
  expect(x.last()).toContain("在吗");
  expect(x.last()).not.toContain("暗号是烟青");
});
