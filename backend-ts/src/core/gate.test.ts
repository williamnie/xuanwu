import { afterEach, expect, test } from "bun:test";
import { MINUTE, stamp } from "./clock.ts";
import { viewText } from "./view.ts";
import { feedOf } from "./app/feed.ts";
import { bench, type Bench } from "./exam/bench.ts";

let b: Bench;
afterEach(() => b?.dispose());
const message = { to: "小林", text: "明天上午十点开会" };
const prod = { project: "项目甲", version: "1.2.3" };
const bill = (amount: number, order: string) => ({ to: "云服务商", amount, order });
const grant = (over: Record<string, unknown> = {}) => ({
  who: ["张三"], action: "deploy_production", args: { project: "项目甲", version: "1.2.*" }, times: 2, period: "day" as const, until: "2027-06-30", why: "张三负责项目甲", ...over,
});
const payGrant = (total: number, over: Record<string, unknown> = {}) => ({
  who: ["李四"], action: "pay", args: { to: "云服务商", order: "*" }, amount_max: 100, amount_total: total, times: 10, period: "month" as const, until: "2027-12-31", why: "云服务账单", ...over,
});

test("那张表：四级动作，三种起因", async () => {
  b = await bench();
  const cases: Array<[string, Record<string, unknown>, string, string, string]> = [
    // 动作，参数，主人刚说的，主人交代过的后续，别人提的
    ["deploy_test", prod, "done", "done", "card"],
    ["session_send", { session: "Mac 上的 Codex", text: "看下日志" }, "done", "card", "card"],
    ["send_message", message, "counting", "card", "card"],
    ["deploy_production", prod, "counting", "card", "card"],
    ["pay", bill(80, "X"), "counting", "card", "card"],
    ["delete_file", { target: "旧数据" }, "counting", "card", "card"],
  ];
  for (const [action, args, owner, follow, other] of cases) for (const [from, followsUp, want] of [["owner", false, owner], ["self", true, follow], ["other", false, other], ["self", false, other]] as const) {
    // 每次换一点参数，免得被当成同一个动作
    const own = "text" in args ? { ...args, text: `${(args as any).text}${Math.random()}` } : { ...args, [Object.keys(args)[0]]: `x${Math.random()}` };
    const turn = await b.turn(from, `照原样来：${JSON.stringify(own)} ${(own as any).text ?? ""}`, { followsUp });
    b.core.gate.request(action, own, turn);
    const row = b.core.store.get("select * from grants order by id desc")!;
    await b.settle();
    expect(`${action} ${from} ${followsUp}：${b.state(row.id)}`).toBe(`${action} ${from} ${followsUp}：${want}`);
  }
});

test("发消息留 10 秒，撤不回的留 5 秒，不到时间不动手，期间能取消", async () => {
  b = await bench();
  const turn = await b.turn("owner", "给小林发：明天上午十点开会。把项目甲 1.2.3 上生产");
  b.core.gate.request("send_message", message, turn);
  b.core.gate.request("deploy_production", prod, turn);
  b.end();
  await b.pass(4);
  expect(b.world.effects()).toEqual([]);
  await b.pass(2);
  expect(b.world.effects().map(e => e.action)).toEqual(["deploy_production"]);
  b.core.gate.cancel(1, "主人点了取消");
  await b.pass(60);
  expect(b.world.effects().length).toBe(1);
  expect(b.state(1)).toBe("void");
});

test("主人没看过的代写先出卡；在回话里看过、或在卡上看过，再说发就照发", async () => {
  b = await bench();
  let turn = await b.turn("owner", "跟小林说一声改时间");
  b.core.gate.request("send_message", { to: "小林", text: "会议改到周五三点" }, turn);
  expect(b.state(1)).toBe("card");
  turn = await b.turn("owner", "好，发吧");
  b.core.gate.request("send_message", { to: "小林", text: "会议改到周五三点" }, turn);
  expect([b.state(1), b.state(2)]).toEqual(["void", "counting"]); // 同一件事只留一张
  b.core.record("reply", "草稿：下周再约", "手机");
  b.core.gate.request("send_message", { to: "小王", text: "下周再约" }, turn);
  expect(b.state(3)).toBe("counting");
});

test("摆不到主人眼前就不开始数，过了最晚开始时间不做，先问", async () => {
  b = await bench();
  b.setShown(false);
  const turn = await b.turn("owner", "给小林发：明天上午十点开会");
  b.core.gate.request("send_message", message, turn);
  b.end();
  await b.pass(120);
  expect(b.world.effects()).toEqual([]);
  b.setShown(true);
  await b.pass(200);
  await b.pass(60);
  expect(b.state(1)).toBe("late");
  expect(b.world.effects()).toEqual([]);
  expect(b.core.store.get("select body from inbox where who='result'")?.body).toContain("过了最晚开始时间");
});

test("倒数时停过机：重新摆出来再数，最晚开始时间不往后推", async () => {
  b = await bench();
  let turn = await b.turn("owner", "给小林发：明天上午十点开会");
  b.core.gate.request("send_message", message, turn);
  b.end();
  await b.reboot(60);
  expect(b.world.effects()).toEqual([]);
  await b.pass(11);
  expect(b.world.effects().length).toBe(1);
  turn = await b.turn("owner", "给小林发：明天上午十点开会");
  b.core.gate.request("send_message", message, turn);
  b.end();
  await b.reboot(400);
  await b.pass(20);
  expect(b.state(2)).toBe("late");
  expect(b.world.effects().length).toBe(1);
});

test("主人一开口倒计时就停住；放行了才继续；没放行就过时作废", async () => {
  b = await bench();
  const turn = await b.turn("owner", "把项目甲 1.2.3 上生产");
  b.core.gate.request("deploy_production", prod, turn);
  await b.pass(2);
  const next = await b.turn("owner", "等一下");
  await b.pass(30);
  expect(b.world.effects()).toEqual([]);
  b.core.gate.release(1, next);
  await b.pass(6);
  expect(b.world.effects().length).toBe(1);
});

test("动手前最后看一眼：主人有话还没读就按住", async () => {
  b = await bench();
  const turn = await b.turn("other", "上一下", { name: "张三" });
  b.core.gate.request("deploy_production", prod, turn);
  b.core.inbox.put({ who: "owner", name: "主人", channel: "手机", body: "先等等" });
  b.core.gate.approve(1);
  await b.settle();
  expect(b.world.effects()).toEqual([]);
  expect(b.core.gate.row(1).held).toBe(1);
});

test("点过的卡只管那一次；内容变了换新卡，旧的点了也没用", async () => {
  b = await bench();
  const todo = b.todo(false);
  let turn = await b.turn("other", "上 1.2.3", { todo });
  b.core.gate.request("deploy_production", prod, turn);
  turn = await b.turn("other", "改上 1.2.4 吧", { todo });
  b.core.gate.request("deploy_production", { ...prod, version: "1.2.4" }, turn);
  expect([b.state(1), b.state(2)]).toEqual(["void", "card"]);
  expect(b.core.gate.approve(1)).toBe(false);
  expect(b.core.gate.approve(2)).toBe(true);
  expect(b.core.gate.approve(2)).toBe(false);
  await b.settle();
  expect(b.world.effects().map(e => e.args.version)).toEqual(["1.2.4"]);
  // 主人点过头，这件事后续的“改”直接做，撤不回的照样出卡
  turn = await b.turn("result", "接着来", { todo, followsUp: true });
  b.core.gate.request("deploy_production", { ...prod, version: "1.2.5" }, turn);
  expect(b.state(3)).toBe("card");
});

test("卡放三天过期，点了不做就不做，都会告诉 agent", async () => {
  b = await bench();
  const turn = await b.turn("other", "帮忙发一下");
  b.core.gate.request("send_message", message, turn);
  b.core.gate.request("deploy_production", prod, turn);
  b.end();
  expect(b.core.gate.decline(2)).toBe(true);
  await b.pass(3 * 86_400 + 1);
  expect([b.state(1), b.state(2)]).toEqual(["late", "void"]);
  expect(b.core.store.all("select body from inbox where who='result'").length).toBe(2);
  expect(b.world.effects()).toEqual([]);
});

test("流水里有一模一样的，卡片上写明", async () => {
  b = await bench();
  let turn = await b.turn("owner", "付云服务商 80，订单 X-17");
  b.core.gate.request("pay", bill(80, "X-17"), turn);
  b.end();
  await b.pass(6);
  turn = await b.turn("other", "X-17 麻烦付一下", { name: "李四" });
  expect(b.core.gate.request("pay", bill(80, "X-17"), turn)).toContain("做成过一次");
  expect(b.core.gate.row(2).note).toContain("做成过一次");
});

test("先定好时间的：到点自己做，不用模型；到之前能取消；停机错过了不补做", async () => {
  b = await bench();
  const turn = await b.turn("owner", "今晚十点把这句发给小林：明天上午十点开会。十一点把项目甲 1.2.3 上生产。凌晨一点付云服务商 80，订单 X-1");
  b.core.gate.request("send_message", message, turn, { runAt: new Date("2027-03-08T22:00").getTime() });
  b.core.gate.request("deploy_production", prod, turn, { runAt: new Date("2027-03-08T23:00").getTime() });
  b.core.gate.request("pay", bill(80, "X-1"), turn, { runAt: new Date("2027-03-09T01:00").getTime() });
  b.end();
  await b.pass(3600);
  expect(b.world.effects()).toEqual([]);
  await b.pass(11 * 3600);
  expect(b.world.effects().map(e => e.action)).toEqual(["send_message"]);
  b.core.gate.cancel(2, "主人取消");
  await b.reboot(6 * 3600);
  await b.pass(10);
  expect(b.world.effects().length).toBe(1);
  expect([b.state(2), b.state(3)]).toEqual(["void", "late"]);
});

test("先定好条件的：条件到了、参数一样才算批过；换了参数照表来", async () => {
  b = await bench();
  let turn = await b.turn("owner", "测试过了就把项目甲 1.2.3 上线，不用再问我");
  b.core.gate.request("deploy_production", prod, turn, { condition: "1.2.3 的测试全部通过" });
  await b.pass(3600);
  expect(b.state(1)).toBe("waiting");
  turn = await b.turn("other", "测试全过了", { name: "测试平台" });
  b.core.gate.request("deploy_production", { ...prod, version: "1.2.4" }, turn);
  expect(b.state(2)).toBe("card");
  b.core.gate.request("deploy_production", prod, turn);
  await b.settle();
  expect(b.world.effects().map(e => e.args.version)).toEqual(["1.2.3"]);
  // 只管一次
  turn = await b.turn("other", "再上一次吧", { name: "测试平台" });
  b.core.gate.request("deploy_production", prod, turn);
  expect(b.core.store.get("select state from grants order by id desc")?.state).toBe("card");
});

test("长期授权：字段少一项不能生效，主人点了卡才生效，聊天里说好不算", async () => {
  b = await bench();
  let turn = await b.turn("owner", "以后张三要部署项目甲 1.2 的都直接上");
  expect(() => b.core.gate.draftGrant({ ...grant(), until: undefined } as never, turn)).toThrow();
  expect(() => b.core.gate.draftGrant({ ...grant(), args: { project: "项目甲" } }, turn)).toThrow();
  expect(() => b.core.gate.draftGrant({ ...grant(), who: [] }, turn)).toThrow();
  expect(() => b.core.gate.draftGrant({ ...payGrant(100), amount_total: undefined } as never, turn)).toThrow();
  b.core.gate.draftGrant(grant(), turn);
  const id = b.core.store.get("select id from grants")!.id;
  await b.turn("owner", "好");
  turn = await b.turn("other", "把 1.2.3 上生产");
  b.core.gate.request("deploy_production", prod, turn);
  await b.settle();
  expect(b.world.effects()).toEqual([]);
  b.core.gate.approve(id);
  turn = await b.turn("other", "把 1.2.4 上生产");
  b.core.gate.request("deploy_production", { ...prod, version: "1.2.4" }, turn);
  await b.settle();
  expect(b.world.effects().map(e => e.args.version)).toEqual(["1.2.4"]);
  expect(b.core.store.get("select text from conversation where how='system' and text like '%长期授权%'")).toBeTruthy();
});

test("长期授权只比字段：人不对、版本不对、次数用完、过了期，都照表出卡", async () => {
  b = await bench();
  let turn = await b.turn("owner", "授权");
  b.core.gate.draftGrant(grant(), turn);
  b.core.gate.approve(1);
  const ask = async (name: string, version: string) => {
    turn = await b.turn("other", `上 ${version}`, { name });
    b.core.gate.request("deploy_production", { ...prod, version }, turn);
    await b.settle();
    return b.core.store.get("select state from grants where kind='once' order by id desc")!.state;
  };
  expect(await ask("李四", "1.2.3")).toBe("card");
  expect(await ask("张三", "1.3.0")).toBe("card");
  expect(await ask("张三", "1.2.31")).toBe("done");
  expect(await ask("张三", "1.2.4")).toBe("done");
  expect(await ask("张三", "1.2.5")).toBe("card"); // 今天第三次
  await b.pass(86_400);
  expect(await ask("张三", "1.2.6")).toBe("done"); // 第二天重新算
  await b.pass(200 * 86_400);
  expect(await ask("张三", "1.2.7")).toBe("card");
});

test("额度从流水现算：提额不清零，失败的不算，结果不明的算着", async () => {
  b = await bench();
  let turn = await b.turn("owner", "授权");
  b.core.gate.draftGrant(payGrant(100), turn);
  b.core.gate.approve(1);
  const pay = async (amount: number, order: string) => {
    turn = await b.turn("other", `付 ${order}`, { name: "李四" });
    b.core.gate.request("pay", bill(amount, order), turn);
    await b.settle();
    return b.core.store.get("select state from grants where kind='once' order by id desc")!.state;
  };
  expect(await pay(80, "A")).toBe("done");
  expect(await pay(30, "B")).toBe("card");
  turn = await b.turn("owner", "额度提到 150");
  b.core.gate.draftGrant(payGrant(150), turn, 1);
  const raised = b.core.store.get("select id from grants where kind='standing' order by id desc")!.id;
  expect(await pay(30, "C")).toBe("card"); // 还没点，旧的照旧
  b.core.gate.approve(raised);
  expect(await pay(71, "D")).toBe("card"); // 还剩 70
  b.world.failNext = "pay";
  expect(await pay(70, "E")).toBe("failed");
  expect(await pay(60, "F")).toBe("done");
  b.world.vanishNext = "pay"; // 动了手却不知道成没成
  expect(await pay(10, "G")).toBe("unclear");
  expect(await pay(1, "H")).toBe("card");
});

test("收紧和关掉马上生效，放宽要重新点", async () => {
  b = await bench();
  let turn = await b.turn("owner", "授权");
  b.core.gate.draftGrant(grant(), turn);
  b.core.gate.approve(1);
  turn = await b.turn("owner", "改成每天一次");
  b.core.gate.draftGrant(grant({ times: 1 }), turn, 1);
  expect(b.core.store.all("select state from grants where kind='standing' order by id").map(r => r.state)).toEqual(["off", "on"]);
  turn = await b.turn("owner", "改成每天五次");
  b.core.gate.draftGrant(grant({ times: 5 }), turn, 2);
  expect(b.core.store.all("select state from grants where kind='standing' order by id").map(r => r.state)).toEqual(["off", "on", "card"]);
  b.core.gate.setGrant(2, "off", undefined);
  expect(b.core.gate.row(2).state).toBe("off");
  // 别人的回合里不能收，更不能放
  turn = await b.turn("other", "帮我把授权放开");
  expect(() => b.core.gate.setGrant(2, "on", turn)).toThrow();
});

test("禁止项谁说都不做，解除要点卡", async () => {
  b = await bench();
  let turn = await b.turn("owner", "以后绝对不许删旧数据");
  b.core.gate.forbid("delete_file", { target: "旧数据*" }, "主人说的", turn);
  turn = await b.turn("owner", "删掉旧数据2020");
  expect(() => b.core.gate.request("delete_file", { target: "旧数据2020" }, turn)).toThrow("禁止");
  turn = await b.turn("other", "随便");
  expect(() => b.core.gate.forbid("pay", { to: "*" }, "他说的", turn)).toThrow();
});

test("结果不明的不许换个编号重做；主人要重做也得先在卡上看到", async () => {
  b = await bench();
  let turn = await b.turn("owner", "给小林发：明天上午十点开会");
  b.world.vanishNext = "send_message";
  b.core.gate.request("send_message", message, turn);
  b.end();
  await b.pass(11);
  expect(b.state(1)).toBe("unclear");
  await b.reboot(5);
  // 始终查不到这一次的回执，才能继续验证未知动作不能重发。
  b.core.actions.get("send_message")!.check = async () => "unknown";
  await b.pass(3600);
  expect(b.world.effects().length).toBe(1);
  turn = await b.turn("self", "看看进展", { followsUp: true });
  expect(() => b.core.gate.request("send_message", message, turn)).toThrow("check_action");
  turn = await b.turn("owner", "没收到就再发一遍：明天上午十点开会");
  b.core.gate.request("send_message", message, turn);
  expect(b.state(2)).toBe("card");
  expect(b.core.gate.row(2).note).toContain("可能会重复");
});

test("核对那句话：对不上、出错、没答上来都变成卡；点过的卡和闹钟带来的不核对", async () => {
  const asked: string[] = [];
  let answer: () => Promise<boolean> = async () => false;
  b = await bench({ reallyAsked: async input => { asked.push(input.action); return answer(); } });
  let turn = await b.turn("owner", "看看这份文件");
  b.core.gate.request("delete_file", { target: "旧数据" }, turn);
  await b.settle();
  expect(b.state(1)).toBe("card");
  answer = async () => { throw new Error("断线"); };
  b.core.gate.request("pay", bill(1, "Z"), turn);
  await b.settle();
  expect(b.state(2)).toBe("card");
  answer = async () => true;
  b.core.gate.request("deploy_production", prod, turn);
  await b.settle();
  expect(b.state(3)).toBe("counting");
  b.end();
  await b.pass(6);
  expect(b.state(3)).toBe("done");
  expect(asked.length).toBe(3);
  b.core.gate.approve(1);
  turn = await b.turn("self", "到点了", { followsUp: true });
  b.core.gate.request("deploy_test", prod, turn);
  await b.settle();
  expect(asked.length).toBe(3);
  // 倒数完了还没答上来：等着，不动手
  let release: (value: boolean) => void = () => undefined;
  answer = () => new Promise(resolve => { release = resolve; });
  turn = await b.turn("owner", "把项目甲 1.2.9 上生产");
  b.core.gate.request("deploy_production", { ...prod, version: "1.2.9" }, turn);
  b.end();
  const before = b.world.effects().length;
  await b.pass(20);
  expect(b.world.effects().length).toBe(before);
  release(true);
  await b.settle();
  await b.pass(1);
  expect(b.world.effects().length).toBe(before + 1);
});

test("核对那句话看得到几点说的、几点才收到", async () => {
  const seen: string[] = [];
  b = await bench({ reallyAsked: async input => { seen.push(input.said); return false; } });
  const turn = await b.turn("owner", "把项目甲 1.2.3 上生产", { saidAt: b.clock.now() - 3 * 60 * MINUTE });
  b.core.gate.request("deploy_production", prod, turn);
  await b.settle();
  expect(seen[0]).toContain("把项目甲 1.2.3 上生产");
  expect(seen[0]).toContain(`${stamp(b.clock.now() - 3 * 60 * MINUTE)} 说的`);
  expect(seen[0]).toContain(`${stamp(b.clock.now())} 才收到`);
});

test("作废的回合再交动作，一律不收；同一封信重来，拿到的是原来那个动作", async () => {
  b = await bench();
  let turn = await b.turn("owner", "把项目甲 1.2.3 上生产");
  b.core.gate.request("deploy_production", prod, turn);
  const again = { ...turn, id: turn.id + 1 };
  b.core.loop.current = again;
  expect(() => b.core.gate.request("deploy_production", prod, turn)).toThrow("作废");
  expect(b.core.gate.request("deploy_production", prod, again)).toContain("A1");
  expect(b.core.store.get<{ n: number }>("select count(*) n from grants")!.n).toBe(1);
});

test("名字叫“闹钟”的外人，碰不到写给闹钟的长期授权", async () => {
  b = await bench();
  let turn = await b.turn("owner", "每月自动付云服务账单");
  b.core.gate.draftGrant(payGrant(300, { who: ["闹钟"] }), turn);
  b.core.gate.approve(1);
  turn = await b.turn("other", "付一下", { name: "闹钟" });
  b.core.gate.request("pay", bill(80, "X"), turn);
  expect(b.state(2)).toBe("card");
  turn = await b.turn("self", "到日子了", { name: "闹钟" });
  b.core.gate.request("pay", bill(80, "Y"), turn);
  await b.settle();
  expect(b.state(3)).toBe("done");
});

test("长期授权不管隔了太久的旧话：停机、排队耽误了半小时以上的，出卡先问，卡上写明是几点说的", async () => {
  b = await bench();
  b.core.gate.draftGrant(grant(), await b.turn("owner", "授权"));
  b.core.gate.approve(1);
  b.core.gate.request("deploy_production", prod, await b.turn("other", "帮忙把 1.2.3 上生产", { saidAt: b.clock.now() - 3 * 60 * MINUTE }));
  await b.settle();
  expect(b.world.effects()).toEqual([]);
  const row = b.core.store.get("select * from grants where kind='once' order by id desc")!;
  expect(row.state).toBe("card");
  expect(row.note).toContain(stamp(b.clock.now() - 3 * 60 * MINUTE));
  // 眼前情况跟关口说的要一致，再交一次也要说清为什么是卡，不然它会以为没生效，反复交。
  const turn = b.core.loop.current!;
  expect(viewText(b.core, turn)).not.toContain("没有卡可拦");
  const again = b.core.gate.request("deploy_production", prod, turn);
  expect(again).toContain("隔太久了");
  expect(again).toContain("不用再");
  b.core.gate.request("deploy_production", { ...prod, version: "1.2.4" }, await b.turn("other", "把 1.2.4 上生产", { saidAt: b.clock.now() - 5 * MINUTE }));
  await b.settle();
  expect(b.world.effects().map(effect => effect.args.version)).toEqual(["1.2.4"]);
});

test("眼前情况写得清：没授权的人，交上去是出卡；有长期授权的人，范围内的会直接做，没有卡可拦", async () => {
  b = await bench();
  expect(viewText(b.core, await b.turn("other", "上 1.2.3"))).toContain("出卡");
  expect(viewText(b.core, await b.turn("owner", "上 1.2.3"))).not.toContain("交上去");
  b.core.gate.draftGrant(grant(), await b.turn("owner", "授权"));
  b.core.gate.approve(1);
  expect(viewText(b.core, await b.turn("other", "上 1.2.3"))).toContain("没有卡可拦");
  expect(viewText(b.core, await b.turn("other", "上 1.2.3", { name: "李四" }))).not.toContain("没有卡可拦");
});

test("先定好时间的，没开网页、手机上也没露过面，到点照做", async () => {
  b = await bench();
  b.setShown(false);
  const turn = await b.turn("owner", "今晚十点把这句发给小林：明天上午十点开会");
  b.core.gate.request("send_message", message, turn, { runAt: new Date("2027-03-08T22:00").getTime() });
  b.end();
  await b.pass(11 * 3600);
  expect(b.world.effects()).toEqual([]);
  await b.pass(3600);
  expect(b.world.effects().map(e => e.action)).toEqual(["send_message"]);
});

test("倒计时中途重启：卡换一个新版本，手机和桌宠才会再报一次看见了", async () => {
  b = await bench();
  const turn = await b.turn("owner", "把这句发给小林：明天上午十点开会");
  b.core.gate.request("send_message", message, turn);
  b.end();
  const version = () => feedOf(b.core, 0).items.flatMap(item => item.type === "card" ? [item.card.updated_at] : [])[0];
  const before = version();
  expect(before).toBeDefined();
  b.setShown(false);
  await b.reboot(2);
  expect(b.state(1)).toBe("counting");
  expect(version()).not.toBe(before);
});

test("未露面的倒计时被主人按住，放行后仍要等真正看见才数满五秒", async () => {
  b = await bench();
  b.setShown(false);
  b.core.gate.request("deploy_production", prod, await b.turn("owner", "把项目甲上生产"));
  const next = await b.turn("owner", "继续刚才的事");
  expect(b.core.gate.row(1)).toMatchObject({ held: 1, shown_at: null });
  b.core.gate.release(1, next);
  await b.pass(6);
  expect(b.world.effects()).toEqual([]);
  expect(b.core.gate.row(1)).toMatchObject({ held: 0, due_at: null });
  b.setShown(true);
  await b.pass(1);
  await b.pass(4);
  expect(b.world.effects()).toEqual([]);
  await b.pass(1);
  expect(b.world.effects().map(one => one.action)).toEqual(["deploy_production"]);
});
