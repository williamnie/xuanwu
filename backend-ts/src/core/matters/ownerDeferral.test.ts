import { afterEach, expect, test } from "bun:test";
import type { Bench } from "../exam/bench.ts";
import { chatDesk } from "../exam/chatDesk.ts";
import { DAY } from "../clock.ts";
import type { ChatFact } from "./contracts.ts";

let b: Bench;
afterEach(() => b?.dispose());
const later = "得等一等哈，我在忙另一个项目😂";
type Ask = { text?: string; about?: string; choices?: string[] };

/** 群里同事点名请主人有空先修，主脑问了主人什么时候安排。 */
async function scene(ask: Ask = {}, request = "页面检查清单里问题比较多，有空先修一下") {
  const x = await chatDesk(); b = x.b;
  x.audience.set("*", "addressed");
  const { db } = x, quote = (id: number) => {
    const row = db.get("select * from source_events where id=?", id)!;
    return { source: row.source, accountKey: row.account_key, kind: "chat", nativeId: row.native_id, revision: row.revision } as ChatFact["replyTo"];
  };
  const { ids: [source] } = await x.receive([request]);
  await x.track(source, "修页面检查清单的问题");
  const question = { text: "甲说页面检查清单里问题比较多，想让你有空先修一下。什么时候安排？", about: "安排时间", choices: ["现在先修", "晚点再安排"], ...ask, sourceId: source };
  expect(await x.use("ask_owner", question)).not.toContain("没做");
  const row = db.get("select lower(hex(matter_id)) mid,id from matter_obligations")!, matterId = "matter:v1:" + row.mid, obligationId = String(row.id);
  const say = async (text: string, extra: Partial<ChatFact> = {}) => (await x.receive([text], { origin: "owner", replyTo: quote(source), ...extra })).ids[0];
  const respond = (sourceId: number, more = {}) => x.use("update_matter", { operation: "respond", sourceId, matterId, rev: 1, obligationId, reason: "主人回了", ...more });
  const back = async (text: string, to: number, extra: Partial<ChatFact> = {}) => (await x.receive([text], { replyTo: quote(to), ...extra })).ids[0];
  const supplement = (sourceId: number) => x.use("update_matter", { operation: "supplement", sourceId, matterId, rev: 1, obligationId, reason: "对方知道了" });
  const card = () => db.get("select state,next_kind,next_at,by_owner from todos where id=1")!;
  const work = () => ({ matters: x.all("select id,state,rev,goal from matters"), due: x.all("select due_at,deliverable from matter_obligations"), grants: x.all("select * from grants"), jobs: x.all("select * from jobs"), said: x.all("select * from inbox where who='owner' or key like 'answer/%'") });
  return { ...x, source, matterId, obligationId, quote, say, respond, back, supplement, card, work };
}

test("主人引用原话说要晚点，时间问题收起来，到点再看；事情还开着，什么都没批准", async () => {
  const x = await scene(), before = x.work(), own = await x.say(later);
  expect(await x.respond(own)).not.toContain("没做");
  const card = x.card();
  expect(card).toMatchObject({ state: "open", next_kind: "wait_for", by_owner: 0 });
  expect(card.next_at).toBe(b.clock.now() + DAY);
  expect(x.db.get("select progress from matter_obligations")!.progress).toBe("responded");
  expect(x.work()).toEqual(before);
  // 对方引用主人这句说知道了，能接到原来的事上。这句没带新内容，待办原样不动。
  const ok = await x.back("好的，按你计划来", own);
  expect(await x.supplement(ok)).toContain("已补充");
  expect(await x.use("save_todo", { id: "T1", sourceId: ok, known: "对方说按主人的计划来" })).toContain("没做");
  expect(await x.use("save_todo", { id: "T1", sourceId: ok, state: "done" })).toContain("没做");
  expect(x.card()).toEqual(card);
  // 到点真的会醒来核对，不是放着就没下文。
  b.clock.set(Number(card.next_at)); x.core.tick();
  expect(x.all("select who,todo from inbox where key like 'check/1/%'")).toEqual([{ who: "self", todo: 1 }]);
});

for (const text of ["晚点再看吧", "好的，忙完再弄哈", "我在忙别的，稍后处理", "不好意思，改天再安排", "得等一等哈，我在跑别的项目😂", "得等一等哈，我在做新的需求😂", "等一下，我手头还有其他活", "稍等哈，我正在赶另一个需求", "＠成员  得等一等哈，我在跑其他模块的😂", "得等一等哈，我在跑验收的😂", "晚点再看，我在弄报表的"])
  test("别的说法也算推后：" + text, async () => {
    const x = await scene();
    await x.respond(await x.say(text));
    expect(x.card()).toMatchObject({ state: "open", next_kind: "wait_for" });
  });

for (const text of ["收到", "等一下", "我在忙另一个项目", "得等一等，先修登录那个", "不用修了", "先别修", "晚点再看，先给他权限", "晚点，是哪个页面？", "等上线了再看", "现在就修", "晚点让乙来修", "得等一等，我在做", "得等一等，我在做这个需求", "得等一等，他在跑别的项目", "我在跑别的项目", "得等一等，我在跑别的项目，你先改首页", "得等一等，我在给他开权限", "明天再看", "下周再弄", "得等一等，我在做新的需求，要不先撤了", "我在跑验收的", "得等一等，他在跑验收的", "得等一等，我在跑这个的", "得等一等，我在弄页面的", "得等一等，我在改检查清单的", "得等一等，我在做你说的", "得等一等，我在弄不用修的", "得等一等，我在跑先给权限的", "得等一等，我在跑验收的，你先上线", "得等一等，我在跑验收的是哪个", "得等一等，我在跑让乙来修的", "得等一等，我在处理要先撤掉的那个版本的"])
  test("不够清楚、夹着别的决定的话，问题留着：" + text, async () => {
    const x = await scene();
    await x.respond(await x.say(text));
    expect(x.card()).toMatchObject({ next_kind: "ask_owner", next_at: null });
  });

const asks: [string, Ask][] = [["范围", { text: "这次修哪些页面？", choices: ["现在先修首页", "晚点再定"] }], ["哪个项目", { text: "他说的是哪个项目？", choices: ["先修甲站", "晚点再说"] }], ["付款", { text: "什么时候付款？", choices: ["现在先处理付款", "晚点再付款"] }],
  ["权限", { text: "什么时候给权限？", choices: ["马上处理权限", "晚点再说"] }], ["上线", { text: "什么时候上线？", choices: ["现在安排上线", "晚点再上线"] }], ["要不要做", { choices: ["现在先修", "不修了", "晚点再安排"] }], ["别的决定", { choices: ["用旧方案", "晚点再安排"] }],
  ["先做哪一处", { text: "先处理首页还是详情页？", choices: ["现在修首页", "晚点修详情页"] }], ["先做哪一处，选项没写全", { text: "先处理首页还是详情页？" }], ["两处先后", { text: "先修首页还是先修详情页？" }], ["选项里带着对象", { choices: ["现在先修首页", "晚点再安排"] }],
  ["哪一天", { text: "明天还是下周？", choices: ["明天处理", "下周处理"] }], ["问题里有日子", { text: "他想周五前修好，什么时候安排？" }], ["选项里有日子", { choices: ["现在先修", "明天再安排"] }], ["都是晚点", { choices: ["晚点再安排", "过几天再说"] }], ["都是现在", { choices: ["现在先修", "马上处理"] }], ["三个选项", { choices: ["现在先修", "晚点再安排", "有空再说"] }]];
for (const [name, ask] of asks)
  test("不是纯粹问时间的，不因为主人说晚点就收：" + name, async () => {
    const x = await scene(ask);
    await x.respond(await x.say(later));
    expect(x.card()).toMatchObject({ next_kind: "ask_owner" });
  });

test("没引用这条原话、引用了别的、换了会话或换了人，都不算", async () => {
  for (const mode of ["没引用", "引用别的", "另一个群", "对别人说", "代发"] as const) {
    const x = await scene(), other = (await x.receive(["午饭吃什么"])).ids[0];
    const id = await x.say(later, mode === "没引用" ? { replyTo: undefined } : mode === "引用别的" ? { replyTo: x.quote(other) } : mode === "另一个群" ? { chatKey: "else" } : mode === "对别人说" ? { recipientKey: "q" } : { origin: "delegated" });
    await x.respond(id);
    expect([mode, x.card().next_kind]).toEqual([mode, "ask_owner"]);
    b.dispose();
  }
  b = undefined as never;
});

test("主人随后改口、问题已经连着活或卡、有两道问题、看板的问题，都留着", async () => {
  for (const mode of ["改口", "对方又提要求", "在跑的活", "待点的卡", "两道题", "看板"] as const) {
    const x = await scene();
    if (mode === "两道题") await x.use("ask_owner", { text: "排在哪件事前面？", about: "先后", choices: ["现在先修", "先忙别的"], sourceId: x.source });
    const own = await x.say(later), turn = x.core.loop.current!;
    if (mode === "改口") await x.say("算了，现在就修");
    if (mode === "对方又提要求") await x.back("不行，今天客户要看", own);
    x.core.loop.current = turn;
    if (mode === "在跑的活") x.db.insert("jobs", { kind: "code", task: "旧任务", todo: 1, state: "running", by_owner: 0, started_at: 1 });
    if (mode === "待点的卡") x.db.insert("grants", { kind: "once", action: "job_code", print: "x", state: "card", todo: 1, created_at: 1, updated_at: 1 });
    if (mode === "看板") x.core.journal.add("mark", { text: "owner-question:1:1", status: JSON.stringify({ issue: { id: 7 } }) });
    await x.respond(own);
    expect([mode, x.card().next_kind]).toEqual([mode, "ask_owner"]);
    b.dispose();
  }
  b = undefined as never;
});

test("复查时间可以由主脑提，但不超过期限；期限已过就不收", async () => {
  const hour = 3_600_000;
  for (const [due, want] of [[5 * hour, 5 * hour], [3 * DAY, DAY], [-hour, null]] as const) {
    const x = await scene(), own = await x.say(later), now = b.clock.now();
    x.db.run("update matter_obligations set due_at=?", now + due);
    await x.respond(own);
    expect(x.card()).toMatchObject(want === null ? { next_kind: "ask_owner" } : { next_kind: "wait_for", next_at: now + want });
    expect(x.db.get("select due_at from matter_obligations")!.due_at).toBe(now + due);
    b.dispose();
  }
  b = undefined as never;
});

test("对方引用主人的话，只有核实过的推后才接得上；带新要求、换了人、引用普通回应的照旧拒绝", async () => {
  const x = await scene(), own = await x.say(later);
  expect(await x.supplement(await x.back("好的，按你计划来", own))).toContain("没做"); // 还没核实
  const y = (b.dispose(), await scene()), mine = await y.say(later);
  await y.respond(mine);
  for (const [text, extra] of [["好的，那明天修", {}], ["好的，顺便部署一下", {}], ["好的，按你计划来", { actorKey: "q" }]] as const) expect([text, await y.supplement(await y.back(text, mine, extra))]).toEqual([text, expect.stringContaining("没做")]);
  const z = (b.dispose(), await scene()), plain = await z.say("收到");
  await z.respond(plain);
  expect(await z.supplement(await z.back("好的，按你计划来", plain))).toContain("没做");
});

test("记回应以前对方已经应了一声，照样收起；说“先忙完手头的”也算晚点", async () => {
  const x = await scene({ text: "现在先修，还是忙完手头的再说？", choices: ["现在就处理", "先忙完手头的再说"] }), own = await x.say(later), turn = x.core.loop.current!;
  await x.back("好的，按你计划来", own);
  x.core.loop.current = turn;
  await x.respond(own);
  expect(x.card()).toMatchObject({ state: "open", next_kind: "wait_for" });
});

test("同一件事里别的待办、等点的卡和在跑的活，一个都不动", async () => {
  const x = await scene(), now = b.clock.now(), mid = x.db.get("select id from matters")!.id;
  const other = x.db.insert("todos", { title: "修清单", want: "清单没问题", by_owner: 0, by_name: "甲", next_kind: "wait_for", next_text: "等改完", state: "open", created_at: now, updated_at: now });
  x.db.run("insert into matter_links(matter_id,entity_type,entity_id,role,from_rev,entity_key) values(?,'todo',?,'owner',1,?)", mid, String(other), Buffer.from("other"));
  x.db.insert("grants", { kind: "once", action: "job_code", print: "x", state: "card", todo: other, created_at: now, updated_at: now });
  x.db.insert("jobs", { kind: "code", task: "改清单", todo: other, state: "running", by_owner: 0, started_at: now });
  const before = { work: x.work(), todo: x.db.get("select * from todos where id=?", other) };
  await x.respond(await x.say(later));
  expect(x.card()).toMatchObject({ state: "open", next_kind: "wait_for" });
  expect({ work: x.work(), todo: x.db.get("select * from todos where id=?", other) }).toEqual(before);
});

test("问题没收起时，对方应一声用 ignore 收下就行，什么都不动；借主人那句接别的话仍不算核实过", async () => {
  const x = await scene({ text: "清单在哪里拿？", about: "清单来源", choices: ["找甲要", "看群文件", "晚点再说"] }), own = await x.say(later);
  await x.respond(own);
  const card = x.all("select * from todos"), ack = await x.back("好的，按你计划来", own), before = x.snapshot();
  expect(await x.supplement(ack)).toContain("没做");
  expect(await x.use("update_matter", { operation: "ignore", sourceId: ack, reason: "对方应了一声" })).toContain("不改变现有事项");
  expect(x.snapshot()).toEqual(before);
  expect(x.all("select * from todos")).toEqual(card);
  expect(x.card()).toMatchObject({ state: "open", next_kind: "ask_owner" });
  for (const text of ["客户说标题也有问题", "那三页归我"]) {
    const more = await x.back(text, own);
    expect([text, await x.supplement(more)]).toEqual([text, expect.stringContaining("没做")]);
    expect([text, await x.use("save_todo", { id: "T1", sourceId: more, known: text })]).toEqual([text, expect.stringContaining("没做")]);
  }
  expect(x.all("select * from todos")).toEqual(card);
});

/** 借这条原件改待办、另建、提问，都不行。不填原件编号也一样。 */
async function locked(x: Awaited<ReturnType<typeof scene>>, sourceId: number, from: string) {
  const before = x.snapshot();
  for (const more of [{ sourceId }, {}]) for (const edit of [{ known: "那三页归甲" }, { next_step: "改详情页" }, { want: "把详情页也修了" }, { title: "修详情页" }, { next: "do_now" }, { next_at: "2099-01-01 10:00" }, { state: "done" }])
    expect([from, edit, await x.use("save_todo", { id: "T1", ...more, ...edit })]).toEqual([from, edit, expect.stringContaining("没做")]);
  expect(await x.save("修详情页", { sourceId })).toContain("没做");
  expect(await x.use("ask_owner", { text: "要修详情页吗？", about: "详情页", choices: ["修", "不修"], sourceId })).toContain("没做");
  expect([from, x.snapshot()]).toEqual([from, before]);
}

for (const text of ["那三页归我", "客户说标题也有问题", "详情页也一起看看哈", "好的，那三页归我", "好的，客户说标题也有问题"])
  test("问题收起以后，对方借主人那句说别的事，接不进来：" + text, async () => {
    const x = await scene();
    const own = await x.say(later); await x.respond(own);
    const more = await x.back(text, own);
    expect(await x.supplement(more)).toContain("没做");
    await locked(x, more, text);
  });

test("对方应的那声接上以后，改不了待办，也不能当跳板：再引用它的话，谁说的都接不进来", async () => {
  const x = await scene(), own = await x.say(later); await x.respond(own);
  const ack = await x.back("好的，按你计划来", own);
  expect(await x.supplement(ack)).toContain("已补充");
  await locked(x, ack, "应声");
  for (const text of ["客户说标题也有问题", "好的"]) {
    const more = await x.back(text, ack);
    expect([text, await x.supplement(more)]).toEqual([text, expect.stringContaining("没做")]);
    await locked(x, more, text);
  }
  const mine = await x.say("嗯，那三页归你", { replyTo: x.quote(ack) }), before = x.snapshot();
  expect(await x.supplement(mine)).toContain("没做");
  expect(await x.use("save_todo", { id: "T1", sourceId: mine, known: "那三页归甲" })).toContain("没做");
  expect(x.snapshot()).toEqual(before);
});

test("中间隔着没登记的话再引用，也接不进来；直接引用原请求的补充照旧", async () => {
  const x = await scene(), own = await x.say(later); await x.respond(own);
  const loose = await x.back("嗯嗯那个页面我看过", own), far = await x.back("客户说标题也有问题", loose);
  expect(await x.supplement(far)).toContain("没做");
  await locked(x, far, "隔一层");
  expect(await x.supplement(await x.back("好的", loose))).toContain("没做");
  const extra = await x.back("客户说标题也有问题", x.source);
  expect(await x.supplement(extra)).toContain("已补充");
  expect(await x.use("save_todo", { id: "T1", sourceId: extra, known: "客户说标题也有问题" })).not.toContain("没做");
  expect(x.card()).toMatchObject({ state: "open", next_kind: "wait_for" });
  const next = await x.back("是首页的标题", extra);
  expect(await x.supplement(next)).toContain("已补充");
});
