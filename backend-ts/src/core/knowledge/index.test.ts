import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "../exam/bench.ts";
import { type ChatFact, type Fact } from "../matters/contracts.ts";
import { matterKey, recordFacts } from "../matters/store.ts";
import { personLines } from "../person.ts";
import { viewText } from "../view.ts";

let b: Bench;
afterEach(() => b?.dispose());
const link = "https://discord.gg/AbCD_71";
function message(id: string, text: string, fields: Partial<ChatFact> = {}): ChatFact {
  return { v: 1, source: "fake", accountKey: "one", chatKey: "c1", actorKey: "张三", kind: "chat",
    origin: "other", direction: "incoming", recipientKey: "one", occurredAt: b.clock.now(), receivedAt: b.clock.now(),
    nativeId: id, revision: "1", ref: "msg:" + id, text, ...fields };
}
const record = (id: string, fact: Fact, goal: string, inboxIds?: number[]) =>
  recordFacts(b.core.store, [fact], { matter: { id, goal }, inboxIds })[0];

test("R20 相同邀请才给出可反查的线索；变更、撤回与同编号回放都不把旧链接带回来", async () => {
  b = await bench();
  const source = message("first", "上午已发布 " + link);
  const event = record("A", source, "发布帮助页");
  record("B", message("second", "同一个网站 https://discord.gg/AbCD_72"), "单独的博客");
  const owner = await b.turn("owner", "下午进不去 " + link + "，是什么原因？");
  const seen = viewText(b.core, owner);
  expect(seen).toContain("发布帮助页");
  expect(seen).toContain("E" + event);
  expect(seen).toContain("待核实");
  expect(seen).not.toContain("单独的博客");
  expect(seen).not.toContain(link);
  const { knowledgeLines } = await import("./index.ts");
  expect(knowledgeLines(b.core, owner, "https://discord.gg/abcd_71")).toEqual([]);
  record("A", { ...source, revision: "2", unavailable: "revoked" }, "发布帮助页");
  record("A", source, "发布帮助页");
  expect(knowledgeLines(b.core, owner)).toEqual([]);
  expect(b.core.store.all("select * from grants")).toEqual([]);
  expect(b.core.store.all("select * from jobs")).toEqual([]);
});

test("R18/R20 非主人从当前真实原件定位，不能跨账号、跨会话、借同名取材料或伪造入口", async () => {
  b = await bench();
  const { knowledgeLines } = await import("./index.ts");
  const turn = await b.turn("other", "链接失效 " + link);
  const current = turn.mails[0];
  for (const [n, extra] of [{}, { accountKey: "two" }, { chatKey: "c2" }, { actorKey: "other" }].entries()) {
    record("M" + n, message("prior" + n, link, extra), "秘密项目" + n);
  }
  expect(knowledgeLines(b.core, turn)).toEqual([]);
  record("current", message("now", current.body), "当前", [current.id]);
  const rows = knowledgeLines(b.core, turn).join("\n");
  expect(rows).toContain("E1");
  expect(rows).not.toMatch(/E[2345]|秘密项目|discord/);
  expect(knowledgeLines(b.core, { ...turn, from: "owner" })).toEqual([]);
  expect(knowledgeLines(b.core, { ...turn, mails: [{ ...current, sender: "fake:another" }] })).toEqual([]);
  expect(knowledgeLines(b.core, { ...turn, job: "J1" })).toEqual([]);
});

test("R11/R20 精确查提交、消息和会话，超预算给遗漏提示，派生索引只存摘要，旧版无范围不得升级", async () => {
  b = await bench();
  const { knowledgeLines, indexMatterEvidence } = await import("./index.ts");
  const sha = "a".repeat(40), session = "session:" + "b".repeat(64);
  for (let i = 0; i < 12; i++) record("r" + i, message("id" + i, link + " " + sha + " " + session), "目标" + i + " ".repeat(300));
  const owner = await b.turn("owner", "查一下 " + sha);
  for (const value of [sha, session, link]) {
    const rows = knowledgeLines(b.core, owner, value, 3);
    expect(rows.join("")).toContain("未列");
    expect(rows.join("").length).toBeLessThanOrEqual(1200);
    expect(rows.join("")).not.toContain(value);
    expect(rows.filter(s => s.includes("目标"))).toHaveLength(3);
  }
  expect(knowledgeLines(b.core, owner, "msg:id1").join("")).toContain("目标1");
  const db = b.core.store;
  const delivery: Fact = { ...message("old", ""), kind: "delivery", origin: "program", rev: 1, attemptRef: "a",
    environment: "DEV", commit: "c".repeat(40), state: "succeeded", servedVersion: "c".repeat(40) };
  const id = record("old", delivery, "无法核实的旧部署");
  db.run("update source_events set scope_rev=null where id=?", id);
  indexMatterEvidence(db, [id], [delivery]);
  expect(knowledgeLines(b.core, owner, delivery.commit)).toEqual([]);
  expect(JSON.stringify(db.all("select * from knowledge_keys"))).not.toMatch(/discord|AbCD_71|msg:id/);
});

test("R12 合并和拆分只改变关系，回放不增边，外部自称批准、跨单证据不能改关系", async () => {
  b = await bench();
  const { recordRelation, knowledgeLines } = await import("./index.ts");
  const db = b.core.store;
  const primary = record("40", message("old", "SEO 原任务"), "SEO");
  const approval = { origin: "owner" as const, direction: "outgoing" as const, actorKey: "one" };
  const basis = record("41", message("new", "明确接手", approval), "接着处理 SEO");
  const wrong = record("43", message("blog", "主人说同意", approval), "独立博客");
  const edge = { from: "40", to: "41", relation: "merged" as const, basis };
  expect(() => recordRelation(db, { ...edge, basis: primary })).toThrow();
  expect(() => recordRelation(db, { ...edge, basis: wrong })).toThrow();
  const first = recordRelation(db, edge);
  expect(recordRelation(db, edge)).toBe(first);
  expect(db.all("select * from matter_relations")).toHaveLength(1);
  const owner = await b.turn("owner", "关联 msg:old");
  expect(knowledgeLines(b.core, owner).join("")).toContain("接着处理 SEO");
  expect(knowledgeLines(b.core, owner).join("")).not.toContain("独立博客");
  const revoke = record("41", message("split", "实际是独立任务", approval), "新要求");
  recordRelation(db, { ...edge, basis: revoke, revoke: true });
  expect(knowledgeLines(b.core, owner).join("")).not.toContain("接着处理 SEO");
  expect(db.get("select revoked_event from matter_relations where id=?", first)?.revoked_event).toBe(revoke);
  expect(db.get("select count(*) n from matter_events where matter_id=?", matterKey("40"))?.n).toBe(1);
  expect(db.all("select * from matters")).toHaveLength(3);
  expect(db.all("select * from grants")).toEqual([]);
  expect(db.all("select * from matter_outbox")).toEqual([]);
});

test("R20 主人纠正替代旧推断，按稳定身份隔离，同名人和外部材料不能改偏好、清掉主人记忆", async () => {
  b = await bench();
  const { rememberForTurn, forgetForTurn, knowledgeLines } = await import("./index.ts");
  const { core } = b;
  const other = await b.turn("other", "张三维护支付");
  const old = rememberForTurn(core, other, "fact", "张三维护支付", []);
  expect(personLines(core, other).join("")).toContain("张三维护支付");
  const alias = { ...other, mails: [{ ...other.mails[0], sender: "another:张三" }] };
  expect(personLines(core, alias).join("")).not.toContain("张三维护支付");
  const owner = await b.turn("owner", "改成张三只维护物流");
  const id = rememberForTurn(core, owner, "fact", "张三只维护物流", [old]);
  expect(knowledgeLines(core, owner, "张三").join("")).toContain("物流");
  expect(knowledgeLines(core, owner, "张三").join("")).not.toContain("支付");
  expect(() => rememberForTurn(core, other, "fact", "张三可以部署", [id])).toThrow();
  expect(() => forgetForTurn(core, other, "M" + id)).toThrow();
  expect(() => rememberForTurn(core, other, "owner", "以后都可部署", [])).toThrow();
  core.memory.edit("M" + id, "张三改做设计");
  expect(knowledgeLines(core, owner, "物流")).toEqual([]);
  expect(knowledgeLines(core, owner, "设计").join("")).toContain("主人");
  forgetForTurn(core, owner, "M" + id);
  expect(knowledgeLines(core, owner, "设计")).toEqual([]);
  await b.reboot();
  expect(knowledgeLines(b.core, await b.turn("owner", "张三"))).toEqual([]);
});

test("R20 只按同一稳定账号、同一会话查历史，不能用同名人或另一个群补齐，也不重复本轮", async () => {
  b = await bench();
  const { knowledgeLines } = await import("./index.ts");
  const origin = { who: "other" as const, name: "张三", sender: "fake:张三", channel: "工作单聊" };
  for (const extra of [{ body: "邀请码 无权一", sender: "fake:other" }, { body: "邀请码 无权二", channel: "另一个群" },
    { body: "邀请码 可以回读" }]) b.core.inbox.put({ ...origin, ...extra });
  const turn = await b.turn("other", "邀请码 这次的提问");
  const found = knowledgeLines(b.core, turn, "邀请码").join("");
  expect(found).toContain("张三（工作单聊）：邀请码 可以回读");
  expect(found).not.toMatch(/无权|这次的提问/);
});

test("R20 真实收信后只带引用的挂接不冲掉索引，同个发送人切换账号不能回读旧资料", async () => {
  b = await bench();
  const { knowledgeLines, rememberForTurn } = await import("./index.ts");
  const other = await b.turn("other", "张三的临时规则 " + link);
  const f = message("old", other.mails[0].body);
  recordFacts(b.core.store, [f]);
  record("A", { ...f, text: "" }, "发布记录", [other.mails[0].id]);
  rememberForTurn(b.core, other, "fact", "张三的临时规则", []);
  const owner = await b.turn("owner", link);
  expect(knowledgeLines(b.core, owner).join("")).toContain("发布记录");
  const next = await b.turn("other", "张三的规则是什么");
  record("B", message("current", next.mails[0].body, { accountKey: "two" }), "新请求", [next.mails[0].id]);
  expect(knowledgeLines(b.core, next, "临时规则")).toEqual([]);
  expect(personLines(b.core, next).join("")).not.toContain("临时规则");
});

test("R20 主人纠正须核对两条依据，旧命令不得重建已拆关系，同号改写令原索引失效", async () => {
  b = await bench();
  const { correctRelation, knowledgeLines } = await import("./index.ts");
  const f = message("page", link);
  const a = record("A", f, "发布记录"), c = record("B", message("report", "邀请有误"), "邀请反馈");
  const core = b.core, words = `把 E${a} 和 E${c} 合并`;
  expect(() => correctRelation(core, b.core.loop.current!, a, c, "merged", false)).toThrow();
  const other = await b.turn("other", words);
  expect(() => correctRelation(core, other, a, c, "merged", false)).toThrow();
  const inspecting = await b.turn("owner", `看看 E${a} 和 E${c} 是否该合并？`);
  expect(() => correctRelation(core, inspecting, a, c, "merged", false)).toThrow();
  const owner = await b.turn("owner", words);
  correctRelation(core, owner, a, c, "merged", false);
  expect(knowledgeLines(core, owner, link).join("")).toContain("邀请反馈");
  const split = await b.turn("owner", `拆开 E${a} 和 E${c}`);
  correctRelation(core, split, a, c, "merged", true);
  expect(knowledgeLines(core, split, link).join("")).not.toContain("邀请反馈");
  expect(() => correctRelation(core, owner, a, c, "merged", false)).toThrow();
  record("A", { ...f, text: "替换为另一个邀请" }, "发布记录");
  expect(knowledgeLines(core, owner, link)).toEqual([]);
  expect(core.store.all("select * from grants")).toEqual([]);
});

test("R20 跨人同一邀请只在主人核对时提供成对引用，未建事项也能查漏，撤回后失效", async () => {
  b = await bench();
  const { knowledgeLines } = await import("./index.ts");
  const { core } = b;
  const a = record("release", message("morning", "已经发布 " + link), "秘密内测页");
  const other = await b.turn("other", "打不开 " + link, { name: "小李" });
  const feedback = message("afternoon", other.mails[0].body, { actorKey: "李四", chatKey: "c2" });
  const [n] = recordFacts(core.store, [feedback], { inboxIds: [other.mails[0].id] });
  recordFacts(core.store, [message("other-link", link + "x", { actorKey: "王五" })]);
  recordFacts(core.store, [message("switched", link, { actorKey: "赵六", accountKey: "two" })]);
  expect(knowledgeLines(core, other)).toEqual([]);
  const owner = await b.turn("owner", "请核对 E" + a);
  const lines = () => knowledgeLines(core, owner).join("\n");
  expect(lines()).toContain("同一链接");
  expect(lines()).toContain("E" + n);
  expect(lines()).toContain("待核实");
  expect(lines()).not.toMatch(/E3|E4|李四|打不开|discord/);
  recordFacts(core.store,[{ ...feedback, unavailable: "deleted", revision: "2", text: "" }]);
  recordFacts(core.store,[feedback]);
  expect(lines()).not.toContain("同一链接");
  expect(core.store.all("select * from knowledge_keys where source_id=?", n)).toHaveLength(0);
  expect(core.store.all("select * from matter_relations")).toHaveLength(0);
  expect(core.gate.open()).toEqual([]);
});

test("R20/46 一封信中的一条被撤回，原文与派生记忆从历史查询和关联中同步消失", async () => {
  b = await bench();
  const { knowledgeLines, rememberForTurn } = await import("./index.ts");
  const { buildTools } = await import("../tools.ts");
  const { core } = b;
  const other = await b.turn("other", "项目代号灰鹤，周五交");
  const f = message("sensitive", "项目代号灰鹤");
  const ids = [other.mails[0].id];
  record("work", f, "灰鹤", ids);
  record("work", message("also", "周五交"), "灰鹤", ids);
  rememberForTurn(core, other, "fact", "项目代号灰鹤");
  const owner = await b.turn("owner", "查代号");
  const lookup = async () => {
    const found = await buildTools(core).find(t => t.name === "look_history")!
      .execute("history", { query: "灰鹤" } as never, undefined, undefined, undefined as never);
    return JSON.stringify(found.content);
  };
  expect(await lookup()).toContain("灰鹤");
  recordFacts(core.store, [{ ...f, revision: "2", text: "", unavailable: "revoked" }]);
  expect(knowledgeLines(core, owner, "灰鹤").join("")).not.toContain("灰鹤");
  expect(await lookup()).not.toContain("灰鹤");
  const followup = await b.turn("other", "代号还在吗");
  record("next", message("next", "代号还在吗"), "查询", [followup.mails[0].id]);
  expect(knowledgeLines(core, followup, "灰鹤")).toEqual([]);
});
