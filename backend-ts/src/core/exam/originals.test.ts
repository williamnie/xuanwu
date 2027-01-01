import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "./bench.ts";
import { buildTools } from "../tools.ts";
import type { ChatFact } from "../matters/contracts.ts";
import { recordFacts } from "../matters/store.ts";

let b: Bench;
afterEach(() => b?.dispose());

/** 一个经核实的单聊渠道。每次 receive 是一封信，信里可以有几条原件。 */
async function desk() {
  b = await bench();
  const { core } = b, db = core.store, words = new Map<string, string>(), audience = new Map<string, "direct" | "group">();
  core.plug({ id: "sample", actions: [], matterText: (_s, _a, key) => words.get(key), matterAudience: (_s, _a, key) => audience.get(key) ?? "direct" });
  const use = async (name: string, args: object) => {
    const got = await buildTools(core).find(t => t.name === name)!.execute(crypto.randomUUID(), args as never, undefined, undefined, undefined as never);
    return (got.content[0] as { text: string }).text;
  };
  let n = 0;
  const receive = async (texts: string[], extra: Partial<ChatFact> = {}, from: "other" | "feed" | "self" = extra.origin === "owner" ? "feed" : "other") => {
    const turn = await b.turn(from, texts.join("\n"), { name: "甲" }), mail = turn.mails[0], owner = extra.origin === "owner";
    if (from === "other") { mail.sender = "sample:p"; db.run("update inbox set sender=? where id=?", mail.sender, mail.id); }
    const ids = texts.flatMap(text => {
      b.clock.set(b.clock.now() + 1000);
      const nativeId = "m" + ++n;
      words.set(nativeId, text);
      return recordFacts(db, [{ v: 1, source: "sample", accountKey: "me", kind: "chat", nativeId, revision: "1", origin: "other", chatKey: "room",
        actorKey: owner ? "self" : "p", recipientKey: owner ? "p" : "me", direction: owner ? "outgoing" : "incoming",
        occurredAt: b.clock.now(), receivedAt: b.clock.now(), ref: "sample:" + nativeId, text, ...extra }], { inboxIds: [mail.id] });
    });
    return { turn, mail, ids };
  };
  const all = (q: string) => db.all(q);
  const snapshot = () => Object.fromEntries(["todos", "matters", "matter_events", "matter_obligations", "matter_links", "jobs", "grants", "matter_outbox"].map(t => [t, all("select * from " + t)]));
  const told = () => all("select text from conversation where how='proactive'");
  const track = (sourceId: number, goal: string, more = {}) => use("update_matter", { operation: "track", sourceId, goal, reason: "同事的请求", ...more });
  const save = (title: string, more = {}) => use("save_todo", { title, want: title, next: "wait_for", next_step: "看结果", ...more });
  return { core, db, use, receive, all, snapshot, told, track, save, audience, words };
}
const question = { text: "先看哪份？", about: "顺序", choices: ["先看合同", "先看图片"] };

// —— 提问和建单

test("第一次就指着没登记过的原件提问或建待办，一步办成，登记和待办同属这条原件", async () => {
  for (const act of ["ask_owner", "tell_owner", "save_todo"]) {
    const x = await desk(), { ids: [e] } = await x.receive(["帮我核对合同，用哪份？"]);
    const said = act === "save_todo" ? await x.save("核对合同", { sourceId: e }) : await x.use(act, { ...question, ...(act === "tell_owner" ? { reply: "choose" } : {}), sourceId: e });
    expect(said).not.toContain("没做");
    expect(x.all("select id from todos")).toHaveLength(1);
    expect(x.all(`select e.source_id from matter_links l join matter_events e on e.matter_id=l.matter_id where l.entity_type='todo' and l.role='owner'`)).toEqual([{ source_id: e }]);
    expect(x.core.gate.open()).toEqual([]);
    expect(x.all("select id from jobs")).toEqual([]);
    b.dispose();
  }
  b = undefined as never;
});

test("合批里只替指着的那条登记，另一条原样留着", async () => {
  const x = await desk(), { ids: [a, z] } = await x.receive(["帮我核对合同", "请检查图片"]);
  expect(await x.save("检查图片", { sourceId: z })).toContain("T1");
  expect(x.all("select distinct source_id from matter_events")).toEqual([{ source_id: z }]);
  expect(x.all("select id from source_events where analysis='pending'")).toContainEqual({ id: a });
});

for (const [why, text, extra] of [["只是知会", "同步一下，昨天的会开完了", {}], ["道谢", "谢谢啦", {}], ["叫停", "合同先别核对了", {}], ["改主意", "合同改成核对附件吧", {}],
  ["确认", "没问题了，已经确认过", {}], ["主人自己的话", "这个账号是哪个？", { origin: "owner" }], ["代发", "帮我核对合同", { origin: "delegated" }], ["对象不明的群话", "帮我核对合同", { recipientKey: null }]] as const)
  test(`不替主脑猜着登记：${why}。什么都不留，说清下一步`, async () => {
    const x = await desk(), { ids: [e], turn } = await x.receive([text], extra, "other");
    const before = x.snapshot();
    for (const said of [await x.save("核对", { sourceId: e }), await x.use("ask_owner", { ...question, sourceId: e })]) {
      expect(said).toContain("没做");
      expect(said).toContain("update_matter");
    }
    expect(x.snapshot()).toEqual(before);
    expect(turn.trackedSources?.size ?? 0).toBe(0);
    expect(x.told()).toEqual([]);
  });

test("同一会话已有在办的事时不自动另立，列出候选；主脑核实是新事后明确登记即可", async () => {
  const x = await desk(), first = await x.receive(["帮我修甲页面的按钮"]);
  await x.track(first.ids[0], "修甲页面按钮"); await x.save("修按钮", { sourceId: first.ids[0] });
  const { ids: [e] } = await x.receive(["帮我做乙页面"]);
  const before = x.snapshot(), said = await x.save("做乙页面", { sourceId: e });
  expect(said).toContain("没做");
  expect(said).toContain("T1");
  expect(said).toContain("supplement");
  expect(x.snapshot()).toEqual(before);
  expect(await x.track(e, "做乙页面")).toContain("已记录事项");
  expect(await x.save("做乙页面", { sourceId: e })).toContain("T2");
});

test("后面那步没过关，先做的登记一起撤回，回合里的记录也还原", async () => {
  const x = await desk(), { ids: [e], turn } = await x.receive(["帮我核对合同"]);
  const before = x.snapshot();
  expect(await x.save("核对", { sourceId: e, next: "check_at", next_at: "2020-01-01 10:00" })).toContain("没做");
  expect(await x.use("ask_owner", { ...question, choices: ["只有一个"], sourceId: e })).toContain("没做");
  expect(x.snapshot()).toEqual(before);
  expect([turn.trackedSources?.size ?? 0, turn.trackedObligations?.size ?? 0]).toEqual([0, 0]);
  expect(await x.save("核对", { sourceId: e })).toContain("T1");
});

// —— 已有待办

test("同一个人的另一件事：带不带原件号都不能改原来的待办", async () => {
  const x = await desk(), first = await x.receive(["修甲页面的按钮"]);
  await x.track(first.ids[0], "修甲页面按钮"); expect(await x.save("修按钮", { sourceId: first.ids[0] })).toContain("T1");
  const { ids: [e] } = await x.receive(["另一个需求，做乙页面"]);
  const before = x.snapshot();
  for (const change of [{ state: "done" }, { known: "乙页面的事" }, { title: "做乙页面" }, { next: "check_at", next_at: "2027-03-20 10:00" }, { state: "stopped" }])
    for (const source of [{ sourceId: e }, {}]) expect([change, await x.use("save_todo", { id: "T1", ...change, ...source })]).toEqual([change, expect.stringContaining("没做")]);
  expect(x.snapshot()).toEqual(before);
  expect(await x.use("save_todo", { id: "T1", known: "x" })).toContain("supplement");
});

test("核实成补充资料以后可以记进展，不能借它结单、改目标或往后推", async () => {
  const x = await desk(), first = await x.receive(["请核实上传故障"]);
  await x.track(first.ids[0], "上传故障"); await x.save("查上传", { sourceId: first.ids[0], next: "check_at", next_at: "2027-03-09 10:00" });
  const { ids: [e] } = await x.receive(["附图里的 Safari 上传按钮是灰色。"]);
  const m = x.db.get("select lower(hex(id)) id,rev from matters")!;
  expect(await x.use("update_matter", { operation: "supplement", sourceId: e, matterId: "matter:v1:" + m.id, rev: m.rev, reason: "截图", waitingForPeer: false, independent: false })).toContain("已补充原件");
  for (const source of [{ sourceId: e }, {}]) {
    expect(await x.use("save_todo", { id: "T1", known: "Safari 上按钮是灰的" + Object.keys(source).length, ...source })).toContain("T1");
    for (const change of [{ state: "done" }, { title: "别的" }, { want: "别的" }, { finish_when: "别的" }, { next: "check_at", next_at: "2027-03-20 10:00" }, { next_at: null }, { next: "ask_owner", next_step: "推吗？" }])
      expect([change, await x.use("save_todo", { id: "T1", known: "k", ...change, ...source })]).toEqual([change, expect.stringContaining("没做")]);
  }
  expect(x.db.get("select state,title,next_at from todos")).toEqual({ state: "open", title: "查上传", next_at: Date.parse("2027-03-09T10:00") });
});

const revise = (x: Awaited<ReturnType<typeof desk>>, id: number) => {
  const row = x.db.get("select * from source_events where id=?", id)!;
  recordFacts(x.db, [{ v: 1, source: row.source, accountKey: row.account_key, kind: "chat", nativeId: row.native_id, revision: "2", origin: "other", chatKey: row.chat_key, actorKey: row.actor_key,
    recipientKey: row.recipient_key, direction: "incoming", occurredAt: row.occurred_at, receivedAt: b.clock.now(), ref: row.ref, text: "先别查了" }]);
};
for (const stale of ["撤回", "改过"]) test(`原请求或补充${stale}以后，漏填编号也不能凭它改待办`, async () => {
  const x = await desk(), { ids: [e] } = await x.receive(["请核实上传故障"]);
  const spoil = (id: number) => stale === "撤回" ? x.db.run("update source_events set unavailable='revoked' where id=?", id) : revise(x, id);
  await x.track(e, "上传故障"); await x.save("查上传", { sourceId: e });
  const { ids: [more] } = await x.receive(["附图里的 Safari 上传按钮是灰色。"]);
  const m = x.db.get("select lower(hex(id)) id,rev from matters")!;
  expect(await x.use("update_matter", { operation: "supplement", sourceId: more, matterId: "matter:v1:" + m.id, rev: m.rev, reason: "截图" })).toContain("已补充原件");
  spoil(more);
  let before = x.snapshot();
  for (const source of [{ sourceId: more }, {}]) expect(await x.use("save_todo", { id: "T1", known: "按钮是灰的", ...source })).toContain("没做");
  expect(x.snapshot()).toEqual(before);
  b.dispose();
  const y = await desk(), { ids: [first] } = await y.receive(["请核实上传故障"]);
  await y.track(first, "上传故障"); await y.save("查上传", { sourceId: first });
  if (stale === "撤回") y.db.run("update source_events set unavailable='revoked' where id=?", first); else revise(y, first);
  before = y.snapshot();
  for (const source of [{ sourceId: first }, {}]) for (const change of [{ state: "done" }, { known: "x" }]) expect(await y.use("save_todo", { id: "T1", ...change, ...source })).toContain("没做");
  expect(y.snapshot()).toEqual(before);
});

test("一批里夹着别的话：没填编号只能记进展，填对原请求才照常改", async () => {
  const x = await desk(), { ids: [a, z] } = await x.receive(["请核实上传故障", "另一个需求，做乙页面"]);
  await x.track(a, "上传故障"); await x.save("查上传", { sourceId: a });
  expect(await x.use("save_todo", { id: "T1", state: "done" })).toContain("sourceId");
  expect(await x.use("save_todo", { id: "T1", sourceId: z, known: "x" })).toContain("没做");
  expect(await x.use("save_todo", { id: "T1", known: "看了一半" })).not.toContain("没做");
  expect(x.db.get("select state from todos")!.state).toBe("open");
  expect(await x.use("save_todo", { id: "T1", sourceId: a, state: "done" })).not.toContain("没做");
});

test("补充资料不能把等着的事改成马上动手，也不能让正在做的停下来干等", async () => {
  const x = await desk(), first = await x.receive(["请核实上传故障"]);
  await x.track(first.ids[0], "上传故障"); await x.save("查上传", { sourceId: first.ids[0], next: "check_at", next_at: "2027-03-09 10:00" });
  const { ids: [e] } = await x.receive(["附图里的 Safari 上传按钮是灰色。"]);
  const m = x.db.get("select lower(hex(id)) id,rev from matters")!;
  await x.use("update_matter", { operation: "supplement", sourceId: e, matterId: "matter:v1:" + m.id, rev: m.rev, reason: "截图" });
  for (const source of [{ sourceId: e }, {}]) expect(await x.use("save_todo", { id: "T1", next: "do_now", next_step: "马上开始处理", ...source })).toContain("没做");
  expect(x.db.get("select next_kind from todos")!.next_kind).toBe("check_at");
  expect(await x.use("save_todo", { id: "T1", known: "按钮是灰的", next_step: "先看 Safari" })).not.toContain("没做");
  x.db.run("update todos set next_kind='do_now',next_at=null");
  expect(await x.use("save_todo", { id: "T1", next: "wait_for", next_step: "等他再说" })).toContain("没做");
});

test("主人改自己的单、原件同一回合里改、复查和结果回合照常", async () => {
  const x = await desk(), { ids: [e] } = await x.receive(["请核实上传故障"]);
  await x.track(e, "上传故障"); await x.save("查上传", { sourceId: e });
  expect(await x.use("save_todo", { id: "T1", sourceId: e, known: "看了一半", next_step: "再看日志" })).not.toContain("没做");
  for (const from of ["result", "self"] as const) { await b.turn(from, "结果", { todo: 1 }); expect(await x.use("save_todo", { id: "T1", known: from })).not.toContain("没做"); }
  await b.turn("owner", "T1 办完了"); expect(await x.use("save_todo", { id: "T1", state: "done" })).not.toContain("没做");
  expect(x.db.get("select state from todos")!.state).toBe("done");
});

test("渠道没有原件编号的旧信，仍按原来的当事人核对", async () => {
  const x = await desk();
  await b.turn("other", "查合同"); expect(await x.save("查合同")).toContain("T1");
  await b.turn("other", "有进展吗"); expect(await x.use("save_todo", { id: "T1", known: "查到一半" })).not.toContain("没做");
  await b.turn("other", "有进展吗", { name: "李四" }); expect(await x.use("save_todo", { id: "T1", known: "x" })).toContain("没做");
});

// —— 拟稿和告知

for (const tool of ["tell_owner", "draft_reply"]) test(`拟稿带上核实过的原件：绑定那一条的责任，回原来的人，仍要主人点头（${tool}）`, async () => {
  const x = await desk(), { ids: [a, z] } = await x.receive(["帮我核对合同", "请检查图片"]);
  await x.track(a, "核对合同"); await x.track(z, "检查图片");
  const reply = tool === "tell_owner" ? { reply: "draft" } : {};
  expect(await x.use(tool, { ...reply, text: "拟好了", reply_text: "图片没问题。", sourceId: z })).not.toContain("没做");
  expect(x.core.gate.open()).toMatchObject([{ action: "send_message", state: "card" }]);
  expect(JSON.parse(x.core.gate.row(1).args)).toEqual({ to: "甲", text: "图片没问题。" });
  const plan = JSON.parse(x.db.get("select plan from matter_sends")!.plan);
  expect(plan.bindings.map((one: { obligationId: string }) => one.obligationId)).toEqual(x.all(`select id from matter_obligations where request_id=${z}`).map(o => o.id));
  expect(b.world.effects()).toEqual([]);
  // 换个写法重复拟同一条，不出第二张。另一条仍可单独拟。
  const oid = plan.bindings[0].obligationId;
  await x.use(tool, { ...reply, text: "拟好了", reply_text: "图片没问题！", sourceId: z, obligationId: oid });
  expect(x.core.gate.open()).toHaveLength(1);
  expect(await x.use(tool, { ...reply, text: "拟好了", reply_text: "合同也没问题。", sourceId: a })).not.toContain("没做");
  expect(x.core.gate.open()).toHaveLength(2);
});

test("单独一条没登记过的来信，带不带原件号拟稿都一样出卡", async () => {
  for (const more of [true, false]) {
    const x = await desk(), { ids: [e] } = await x.receive(["合同看完了吗？"]);
    expect(await x.use("tell_owner", { reply: "draft", text: "拟好了", reply_text: "看完了。", ...(more ? { sourceId: e } : {}) })).not.toContain("没做");
    expect(x.core.gate.open()).toHaveLength(1);
    b.dispose();
  }
  b = undefined as never;
});

test("拟稿的原件和责任对不上、没说清是哪条、不是对方原话，都不出卡", async () => {
  const x = await desk();
  const old = await x.receive(["帮我查旧事"]); await x.track(old.ids[0], "旧事");
  const { ids: [a, z, two], mail } = await x.receive(["帮我核对合同", "请检查图片", "请看附录和条款"]);
  const [mine] = recordFacts(x.db, [{ v: 1, source: "sample", accountKey: "me", kind: "chat", nativeId: "mine", revision: "1", origin: "owner", chatKey: "room", actorKey: "self", recipientKey: "p",
    direction: "outgoing", occurredAt: b.clock.now(), receivedAt: b.clock.now(), ref: "sample:mine", text: "我看看" }], { inboxIds: [mail.id] });
  x.words.set("mine", "我看看");
  await x.track(a, "核对合同"); await x.track(two, "附录"); await x.track(two, "条款");
  const oid = (id: number) => x.db.get("select id from matter_obligations where request_id=?", id)!.id;
  const draft = (more: object) => x.use("tell_owner", { reply: "draft", text: "拟好了", reply_text: "没问题。", ...more });
  for (const bad of [{ sourceId: old.ids[0] }, { sourceId: 9999 }, { sourceId: z, obligationId: oid(a) }, { sourceId: a, obligationId: oid(old.ids[0]) }, { sourceId: z }, { sourceId: two }, { sourceId: mine },
    { sourceId: a, obligationIds: [oid(a), oid(two)] }]) expect([bad, await draft(bad)]).toEqual([bad, expect.stringContaining("没做")]);
  x.db.run("update source_events set unavailable='revoked' where id=?", a);
  expect(await draft({ sourceId: a })).toContain("没做");
  expect(x.core.gate.open()).toEqual([]);
  expect(x.all("select * from matter_outbox")).toEqual([]);
});

test("告诉主人时可以带本轮原件，别的原件照样拒绝；没卡的请示不因带了原件就放过", async () => {
  const x = await desk(), old = await x.receive(["帮我查旧事"]), { ids: [e] } = await x.receive(["会议改到三点"]);
  for (const reply of ["just_fyi", "only_owner_knows"]) {
    expect(await x.use("tell_owner", { reply, text: reply, sourceId: e })).toContain("告诉主人");
    expect(await x.use("tell_owner", { reply, text: reply, sourceId: old.ids[0] })).toContain("没做");
  }
  expect(await x.use("tell_owner", { reply: "wants_action", text: "要部署吗", sourceId: e })).toContain("还没有卡");
  expect(x.told()).toHaveLength(2);
});

test("拒绝时说得出该怎么改，只列本轮的原件号", async () => {
  const x = await desk(), old = await x.receive(["帮我查旧事"]); await x.track(old.ids[0], "旧事");
  const { ids: [e] } = await x.receive(["我这边好了"], { origin: "owner" });
  expect(await x.use("update_matter", { operation: "respond", sourceId: e, reason: "回了" })).toMatch(/matter:v1:.*(ignore|track)/s);
  const wrong = await x.use("update_matter", { operation: "track", sourceId: old.ids[0], goal: "x", reason: "x" });
  expect(wrong).toContain("E" + e);
  expect(wrong).not.toMatch(new RegExp(`E${old.ids[0]}(?!\\d)`));
  await x.receive(["再看看"]);
  const m = x.db.get("select lower(hex(id)) id from matters")!;
  expect(await x.use("update_matter", { operation: "supplement", sourceId: e + 1, matterId: "matter:v1:" + m.id, rev: 9, reason: "x" })).toContain("第 1 版");
});
