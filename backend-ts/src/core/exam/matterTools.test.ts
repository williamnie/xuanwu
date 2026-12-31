import { expect, test } from "bun:test";
import { bench } from "./bench.ts";
import { buildTools } from "../tools.ts";
import { recordFacts } from "../matters/store.ts";
import { mengHao } from "./mengHao.ts";
import { viewText } from "../view.ts";

test("R16 首次承诺可登记、改期幂等，非本轮原件不能冒领", async () => {
  const b = await bench();
  try {
    const core = b.core, turn = await b.turn("self", "承诺扫描");
    const [sourceId, stranger] = recordFacts(core.store, mengHao().facts.slice(2,4));
    core.store.run("insert into source_inbox values (?,?)", sourceId, turn.mails[0].id);
    const tool = buildTools(core).find(t => t.name === "update_matter")!;
    const call = async (args: object) => (await tool.execute("tool", args as never, undefined, undefined, undefined as never)).content[0];
    await call({ operation: "track", sourceId, goal: "把结果交给对方", reason: "主人答应明早给结果", dueWords: "明早" });
    const saved = core.store.get("select * from matter_refs")!;
    expect(saved.state).toBe("open");
    expect(core.store.get("select due_words from matter_obligations")?.due_words).toBe("明早");
    const update = { operation: "reschedule", sourceId, matterId: saved.canonical_id, reason: "改到明晚", dueWords: "明晚" };
    await call(update); await call(update);
    expect(core.store.get("select due_words from matter_obligations")?.due_words).toBe("明晚");
    expect(core.store.all("select * from matters")).toHaveLength(1);
    expect(JSON.stringify(await call({ ...update, sourceId: stranger }))).toContain("没做");
    expect(core.gate.open()).toHaveLength(0);
  } finally { b.dispose(); }
});

test("R26 同一原件两次提出相同问题只留一张决定卡，不因措辞变化重复通知", async () => {
  const b = await bench();
  try {
    const { core } = b;
    const turn = await b.turn("other", "你看要选哪个");
    const ask = buildTools(core).find(t => t.name === "ask_owner")!;
    for (const text of ["选哪天？", "想选哪一天？"]) await ask.execute("ask", {
      text, about: "日期", choices: ["周三", "周四"],
    } as never, undefined, undefined, undefined as never);
    expect(core.store.all("select * from todos where next_kind='ask_owner'")).toHaveLength(1);
    expect(core.store.all("select * from conversation where how='proactive'")).toHaveLength(1);
    expect(turn.void).toBeUndefined();
  } finally { b.dispose(); }
});

test("R06 原任务协作入口不允许其他同事代为取消", async () => {
  const b = await bench();
  try {
    const turn = await b.turn("other", "取消另一个人的工作");
    viewText(b.core, turn);
    const talk = buildTools(b.core).find(t => t.name === "guide_job")!;
    const result = await talk.execute("a", { job: "J1", purpose: "cancel" } as never, undefined, undefined, undefined as never);
    expect(JSON.stringify(result.content)).toContain("没做");
    expect(b.core.store.all("select * from jobs")).toHaveLength(0);
  } finally { b.dispose(); }
});

test("R01/R17 主脑先判断请求再派活，使用同一原件与责任；另一账号不能沿用原会话", async () => {
  const b = await bench();
  try {
    const { core } = b, t = await b.turn("other", "部署到 DEV");
    const request = mengHao().facts[0];
    if (request.kind !== "chat") throw Error("缺少测试消息");
    const [sourceId] = recordFacts(core.store, [request], { inboxIds: [t.mails[0].id] });
    expect(viewText(core, t)).toContain("E" + sourceId);
    const tool = buildTools(core).find(one => one.name === "update_matter")!;
    await tool.execute("new", { sourceId, operation: "track", goal: "发 DEV", reason: "同事请求", environment: "DEV" },
      undefined, undefined, undefined as never);
    core.requester.bindTurn(t);
    const job = core.jobs.reserve("research", "核实", { turn: t.id, byOwner: false });
    expect(core.store.all("select * from matters")).toHaveLength(1);
    expect(core.store.all("select * from matter_obligations")).toHaveLength(1);
    const other = await b.turn("other", "等等");
    recordFacts(core.store, [{ ...request, nativeId: "new", accountKey: "another" }], { inboxIds: [other.mails[0].id] });
    expect(core.requester.matches(job, other)).toBe(false);
    expect(viewText(core, other)).not.toContain("J" + job);
  } finally { b.dispose(); }
});
