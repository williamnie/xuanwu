import { afterEach, expect, test } from "bun:test";
import { chatBench, type ChatBench, ME, START } from "./chatBench.ts";

/**
 * 替主人回话，真正发出去以前再看一眼那个聊天。主人 2026-12-28 定的：卡能放三天，点的时候对方可能又说了话，
 * 主人可能已经自己回过了，照旧发出去就是一句过时的话。
 */
let c: ChatBench, b: ChatBench["b"], world: ChatBench["world"];
afterEach(() => c.close());
const { direct, group, history, letters, heard, results, act, read, sent, until } = new Proxy({} as ChatBench, { get: (_, key) => (...args: unknown[]) => (c as any)[key](...args) });
async function open(quiet?: number) { c = await chatBench({ quiet }); ({ b, world } = c); }
async function card(text?: string) { await open(); await c.card(text); expect(b.state(1)).toBe("card"); }

test("卡摆着的时候对方又说了话：点了也不发，交回给它重新看；看过还是原话，再交就直接发，只一次", async () => {
  await card();
  direct({ id: "d2", text: "不开了，改明天" });
  await heard("改明天");
  expect(b.core.gate.approve(1)).toBe(true);
  await until(() => b.state(1) === "agreed");
  expect(sent()).toEqual([]);
  const letter = results().at(-1)!;
  expect(letter).toContain("张三又说了话");
  expect(letter).not.toContain("改明天"); // 对方的原话不混进程序写的信里，要看自己去翻
  await read("单聊1");
  const turn = await b.turn("self", "重新看过了", { followsUp: true });
  act({ chat: "单聊1", text: "十点" }, turn);
  await until(() => b.state(2) === "done");
  expect(sent()).toEqual(["--content=十点"]);
  expect(b.state(1)).toBe("void");
});

test("重新看过要改字的，就是新的一张卡，原来那次同意不能顺带用上", async () => {
  await card();
  direct({ id: "d2", text: "不开了，改明天" });
  await heard("改明天");
  b.core.gate.approve(1);
  await until(() => b.state(1) === "agreed");
  act({ chat: "单聊1", text: "好，明天见" }, await b.turn("self", "重新看过了", { followsUp: true }));
  expect(b.state(2)).toBe("card");
  expect(b.state(1)).toBe("void");
  await b.settle();
  expect(sent()).toEqual([]);
});

test("主人已经自己回过了：不发", async () => {
  await card();
  direct({ id: "d2", text: "十点半", from: ME, name: "小北" });
  await heard("十点半");
  b.core.gate.approve(1);
  await until(() => b.state(1) === "agreed");
  expect(results().at(-1)).toContain("主人自己在那边说了话");
  expect(sent()).toEqual([]);
});

test("推送没收到、只有钉钉那边翻得到的新话，也算；翻出来的旧消息不算", async () => {
  await card();
  history("od-zhang", [{ id: "old", text: "上周的事", at: START - 86_400_000 }]);
  await read("单聊1");
  history("od-zhang", [{ id: "old2", text: "更早的事", at: START - 90_000_000 }]);
  b.core.gate.approve(1);
  await until(() => b.state(1) === "done");
  act({ chat: "单聊1", text: "在三楼" }, await b.turn("other", "在哪"));
  history("od-zhang", [{ id: "h9", text: "找到了", at: START + 60_000 }]);
  b.core.gate.approve(2);
  await until(() => b.state(2) === "agreed");
  expect(sent()).toEqual(["--content=十点"]);
});

test("翻不了那边的记录，就按本机记下的看，没有新话照发", async () => {
  await card();
  world.flag("history-fail-od-zhang");
  b.core.gate.approve(1);
  await until(() => b.state(1) === "done");
  expect(sent()).toEqual(["--content=十点"]);
});

test("群里旁人闲聊不耽误发；问的那个人又说了话才重新看", async () => {
  await open();
  group({ id: "g1", text: "@我 几点开会" }, true);
  await letters(1);
  act({ chat: "群1", text: "十点" }, await b.turn("other", "几点开会"));
  group({ id: "g2", text: "中午吃啥", from: "od-li", name: "李四" });
  await Bun.sleep(150);
  b.core.gate.approve(1);
  await until(() => b.state(1) === "done");
  act({ chat: "群1", text: "三楼" }, await b.turn("other", "在哪"));
  group({ id: "g3", text: "哦看到了" });
  await Bun.sleep(150);
  b.core.gate.approve(2);
  await until(() => b.state(2) === "agreed");
  expect(sent()).toEqual(["--content=十点"]);
});

test("按长期授权直接发的，它还没看到的新话也算：这次不发，写信告诉它", async () => {
  await open(600);
  direct({ id: "d1", text: "几点开会" });
  const [mail] = await letters(1);
  b.core.gate.draftGrant({ who: ["张三"], action: "dingtalk_send", args: { chat: "单聊*", text: "*" }, times: 20, period: "day", until: "2027-06-30", why: "一对一告知事实" }, await b.turn("owner", "一对一的都直接回"));
  b.core.gate.approve(1);
  const turn = await b.turn("other", "几点开会");
  turn.mails = [mail]; turn.channel = mail.channel;
  direct({ id: "d2", text: "算了不用了" });
  await until(() => world.lines("live-all-direct").length === 2);
  await Bun.sleep(150); // 收到了，还没安静够，信没送
  act({ chat: "单聊1", text: "十点" }, turn);
  await until(() => b.state(2) === "failed");
  expect(results().at(-1)).toContain("张三又说了话");
  expect(sent()).toEqual([]);
});

test("主人当面交代要发的，对方这时插一句也照发", async () => {
  await open();
  direct({ id: "d1", text: "几点开会" });
  await letters(1);
  act({ chat: "单聊1", text: "十点" }, await b.turn("owner", "回张三：十点"));
  expect(b.state(1)).toBe("counting");
  direct({ id: "d2", text: "在吗" });
  await heard("在吗");
  b.end();
  await b.pass(11);
  await until(() => b.state(1) === "done");
  expect(sent()).toEqual(["--content=十点"]);
});

test("正在看的时候取消了，就不发", async () => {
  await card();
  world.flag("history-slow");
  b.core.gate.approve(1);
  await Bun.sleep(50);
  expect(b.state(1)).toBe("counting");
  b.core.gate.cancel(1, "主人取消的");
  await b.settle();
  await Bun.sleep(100);
  expect(b.state(1)).toBe("void");
  expect(sent()).toEqual([]);
});

test("R30 有交付绑定的草稿遇到原渠道断线不能假定对方没有新消息", async () => {
  await card();
  world.flag("history-fail-od-zhang");
  const action = b.core.actions.get("dingtalk_send")!;
  const args = { chat: "单聊1", text: "十点" };
  const reason = await action.moved!(args, action.mark!(args)!, true);
  expect(reason).toContain("原会话未核实");
  expect(sent()).toEqual([]);
});
