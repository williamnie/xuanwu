import { afterEach, expect, test } from "bun:test";
import type { Bench } from "../exam/bench.ts";
import { chatDesk } from "../exam/chatDesk.ts";
import { printOf } from "../gateRows.ts";
import { subjectVersion } from "../subjects.ts";
import type { Conversation, Judgment } from "./contracts.ts";
import { prepareDraft } from "./delivery.ts";
import { onlyAsksWhich } from "./draftScope.ts";
import { loadMatter, proposeReply } from "./integration.ts";
import { materialsOf } from "./sources.ts";

let b: Bench;
afterEach(() => b?.dispose());

/** 请求写明了环境，还没有任何交付。send 是主人点头以后，假渠道真的回了执。 */
async function scene(text = "帮我把新版部署到测试环境。", more: { environment?: string; todo?: boolean } = {}) {
  const x = await chatDesk(); b = x.b;
  const { core, db } = x, { ids: [e], turn } = await x.receive([text]), origin = turn.mails[0];
  await x.track(e, "发布新版", { environment: more.environment ?? "DEV" });
  if (more.todo !== false) expect(await x.save("发布新版", { sourceId: e })).toContain("T1");
  const draft = (reply_text: string, extra = {}) => x.use("draft_reply", { text: "请确认", reply_text, sourceId: e, ...extra });
  const send = async () => { b.end(); expect(core.gate.approve(1)).toBe(true); await b.pass(6); core.tick(); };
  const now = () => ({ progress: db.get("select progress from matter_obligations order by rowid")!.progress, matter: db.get("select state from matters")!.state });
  const target = () => db.all("select * from matter_delivery_targets");
  return { ...x, e, origin, draft, send, now, target };
}

for (const text of ["要发布哪个版本？", "收到，要发布哪个版本？", "你好，想确认一下，是发最新的 main 吗？", "是哪个项目的新版？", "版本号是多少？是哪个分支？", "是发main吗？", "是不是发 main", "是最新的v2？"])
  test("写明了环境、还没交付时，照样能问清楚；点头前不发，发出去也还欠着：" + text, async () => {
    const x = await scene(), before = x.target();
    expect(await x.draft(text)).not.toContain("没做");
    expect(x.core.gate.row(1).state).toBe("card");
    expect(b.world.effects()).toHaveLength(0);
    await x.send();
    expect(b.world.effects()).toHaveLength(1);
    expect(x.now()).toEqual({ progress: "responded", matter: "open" });
    expect(x.target()).toEqual(before);
    expect(x.all("select * from jobs")).toEqual([]);
    expect(x.all("select action from grants")).toHaveLength(1);
  });

for (const text of ["已核实并部署成功。", "已经发了 v2，要回滚吗？", "部署好了，你验收一下可以吗？", "我先发 v2 可以吗？", "改成发到生产可以吗？", "要不要发到生产？", "发到开发还是测试？", "换成 v3 行吗？", "另外要不要顺便开权限？", "好的，马上发", "还没发布，晚点给你", "收到", "要发布哪个版本？我这边先部署 v2。", "哪个版本同意上线？", "账号密码是多少？", "明天发可以吗？", "是最新的v2", "是发main。", "是发main，对吧", "是发main，是哪个分支？", "是main。要发布哪个版本？"])
  test("不只是在问清楚的，仍要先有核实过的交付：" + text, async () => {
    const x = await scene("帮我把新版部署到测试环境。", { environment: "TEST" });
    expect([text, await x.draft(text)]).toEqual([text, expect.stringContaining("没做")]);
    expect(x.core.gate.open()).toEqual([]);
    expect(x.all("select * from matter_outbox")).toEqual([]);
    expect(x.now()).toEqual({ progress: "pending", matter: "open" });
  });

test("活的结果、看板、待办回看和几项一起回的，不走这条路", async () => {
  const x = await scene(), ask = "要发布哪个版本？", { origin } = x, now = b.clock.now();
  const job = x.db.insert("jobs", { kind: "code", task: "发布", todo: 1, state: "done", result: "好了", by_owner: 0, started_at: now, ended_at: now });
  for (const item of [{ origin, job }, { origin, issue: 7 }, { origin, todo: 1 }]) expect(() => prepareDraft(x.core, item, ask)).toThrow();
  const first = String(x.db.get("select id from matter_obligations")!.id), matterId = "matter:v1:" + x.db.get("select lower(hex(id)) id from matters")!.id;
  expect(prepareDraft(x.core, { origin }, ask).bindings).toMatchObject([{ obligationId: first, purpose: "clarify" }]);
  x.db.run("delete from matter_outbox");
  await x.track(x.e, "发布文档", { matterId, environment: "DEV" });
  const ids = x.all("select id from matter_obligations").map(row => String(row.id));
  expect(ids).toHaveLength(2);
  expect(() => prepareDraft(x.core, { origin, obligationIds: ids }, ask)).toThrow();
  expect(() => prepareDraft(x.core, { origin, obligationId: first }, ask)).toThrow();
});

test("问过以后范围改了、对方又说了话，旧卡点了也不发", async () => {
  for (const mode of ["改了范围", "对方又说话", "换了环境"] as const) {
    const x = await scene();
    expect(await x.draft("要发布哪个版本？")).not.toContain("没做");
    if (mode === "改了范围") x.db.run("update matters set rev=rev+1");
    if (mode === "换了环境") x.db.run("update matter_delivery_targets set target_json=json_set(target_json,'$.environment','prod')");
    if (mode === "对方又说话") await x.receive(["先等等，版本还没定"]);
    b.end(); x.core.gate.approve(1); await b.pass(6); x.core.tick();
    expect([mode, b.world.effects().length]).toEqual([mode, 0]);
    expect(x.now().progress).toBe("pending");
    b.dispose();
  }
  b = undefined as never;
});

test("拟稿核对自己也认正文：标成问清版本、写的却是结果、承诺或好几项，一律不出稿", async () => {
  const x = await scene(), { db } = x, id = "matter:v1:" + db.get("select lower(hex(id)) id from matters")!.id;
  const plan = (text: string) => {
    const snapshot = loadMatter(db, id), [ob] = snapshot.obligations, { v, rev, matterId, lastSeq, decidedSeq, watermarks } = snapshot;
    const talk: Conversation = { original: ob.beneficiary, current: ob.beneficiary, watermarks, facts: materialsOf(x.core, id), gap: null, request: ob.request,
      draft: { text, target: ob.beneficiary, basis: { v, rev, matterId, lastSeq, decidedSeq, watermarks }, bindings: [{ obligationId: ob.id, request: ob.request, rev, purpose: "clarify" }] } };
    const judgment: Judgment = { choice: "attach", candidates: [matterId], reason: "核对", next: { kind: "reply", reason: "确认" }, evidence: [ob.request], operations: [],
      changes: [{ obligationId: ob.id, request: ob.request, purpose: ob.deliverableKey, proposal: "respond", evidence: [] }] };
    return proposeReply(db, snapshot, [talk], judgment, 0).proposed.reply!.status;
  };
  expect(plan("要发布哪个版本？")).toBe("draft");
  for (const text of ["已经部署成功。", "好的，马上发", "是发main。", "发到生产可以吗？"]) expect([text, plan(text)]).toEqual([text, "clarify"]);
  db.insert("matter_obligations", { ...db.get("select * from matter_obligations")!, id: "another", deliverable_key: "another" });
  expect(loadMatter(db, id).obligations).toHaveLength(2);
  expect(plan("要发布哪个版本？")).toBe("clarify");
});

test("发送前再认一次正文和责任：内容被换成结果、后来多出一项，点了也不发", async () => {
  for (const mode of ["照原样", "换成结果", "多出一项"] as const) {
    const x = await scene(), { db } = x;
    expect(await x.draft("要发布哪个版本？")).not.toContain("没做");
    if (mode === "换成结果") {
      // 连指纹都对得上的假内容，也要被最后一道拦住。
      const row = db.get("select * from grants where id=1")!, args = JSON.stringify(row.args).includes("要发布哪个版本？") && JSON.parse(String(row.args).replace("要发布哪个版本？", "已经部署成功。"));
      expect(args).toBeTruthy();
      const print = printOf(String(row.action), args);
      db.run("update grants set args=?,print=? where id=1", JSON.stringify(args), print);
      db.run("update matter_sends set fingerprint=? where grant_id=1", subjectVersion([1, row.action, JSON.stringify(args), print, row.created_at]));
    }
    if (mode === "多出一项") {
      const ob = db.get("select * from matter_obligations")!, copy = { ...ob, id: "another", deliverable_key: "another" };
      db.insert("matter_obligations", copy);
    }
    b.end(); x.core.gate.approve(1); await b.pass(6); x.core.tick();
    expect([mode, b.world.effects().length]).toEqual([mode, mode === "照原样" ? 1 : 0]);
    b.dispose();
  }
  b = undefined as never;
});

test("给过长期授权也不自动发，照样出卡等主人点", async () => {
  const x = await scene(), { db } = x;
  expect(await x.draft("要发布哪个版本？")).not.toContain("没做");
  const row = db.get("select * from grants where id=1")!, now = b.clock.now();
  b.dispose();
  const y = await scene(); // 换一张干净的桌子，先放好授权再拟稿。
  y.db.insert("grants", { kind: "standing", action: row.action, spec: JSON.stringify({ action: row.action, args: JSON.parse(String(row.args)), who: ["甲"], accounts: ["sample:p"], times: 9, period: "day", until: "2099-01-01" }), print: "", state: "on", created_at: now, updated_at: now });
  expect(await y.draft("要发布哪个版本？")).not.toContain("没做");
  expect(y.db.get("select state from grants where kind='once'")!.state).toBe("card");
  b.end(); await b.pass(6);
  expect(b.world.effects()).toHaveLength(0);
  expect(y.now().progress).toBe("pending");
});

const retry = /draft_reply.*一个.*(?:项目|分支|版本)/su;
test("想问清却写得太杂被拦时，说明可以只问一个简单问题再交一次；照着做能出卡，仍要主人点", async () => {
  const x = await scene();
  for (const text of ["这次是发新版还是旧版？测试环境和生产环境都要发吗？验收由谁来做？", "要发布哪个版本？发到哪个环境？", "版本定了吗，明天发可以吗？"]) {
    const said = await x.draft(text);
    expect([text, said]).toEqual([text, expect.stringContaining("交付尚未核实")]);
    expect([text, said]).toEqual([text, expect.stringMatching(retry)]);
    expect(said.length).toBeLessThan(200);
  }
  expect(x.core.gate.open()).toEqual([]);
  expect(x.now()).toEqual({ progress: "pending", matter: "open" });
  expect(await x.draft("要发布哪个版本？")).not.toContain("没做");
  expect(x.core.gate.row(1).state).toBe("card");
  expect(b.world.effects()).toHaveLength(0);
});

test("不是在问、说了结果，或者简单问了也过不去的，不提这条路", async () => {
  const x = await scene();
  for (const text of ["已核实并部署成功。", "好的，马上发", "是发main。", "部署好了，你验收一下可以吗？"]) {
    const said = await x.draft(text);
    expect([text, said]).toEqual([text, expect.stringContaining("没做")]);
    expect([text, said]).toEqual([text, expect.not.stringMatching(retry)]);
  }
  const ask = "这次是发新版还是旧版？测试环境和生产环境都要发吗？", message = (item: object) => { try { prepareDraft(x.core, item as never, ask); return "过了"; } catch (error) { return String(error); } };
  expect(message({ origin: x.origin })).toMatch(retry);
  const job = x.db.insert("jobs", { kind: "code", task: "发布", todo: 1, state: "done", result: "好了", by_owner: 0, started_at: 1, ended_at: 2 });
  for (const more of [{ job }, { issue: 7 }, { todo: 1 }]) expect(message({ origin: x.origin, ...more })).not.toMatch(retry);
  const turn = x.core.loop.current!;
  await x.receive(["我问问看"], { origin: "owner" }); // 主人已经跟对方说过话，再简单的问法也要先核对。
  x.core.loop.current = turn;
  expect(message({ origin: x.origin })).not.toMatch(retry);
  x.db.run("delete from source_events where origin='owner'");
  expect(message({ origin: x.origin })).toMatch(retry);
  x.db.insert("matter_obligations", { ...x.db.get("select * from matter_obligations")!, id: "another", deliverable_key: "another" });
  expect(message({ origin: x.origin, obligationId: String(x.db.get("select id from matter_obligations where id!='another'")!.id) })).not.toMatch(retry);
});

test("提示说写一个简单问题就行，平常的问法就得真能过；夹了别的意思的照样不过", () => {
  const ok = ["要发布哪个版本？", "请问这次要发布的是哪个版本？", "你说的是哪个项目？", "你说的新版是哪个版本？", "新版是指哪个版本？", "麻烦确认一下是哪个版本？", "想确认下是哪个版本", "请确认要发布的版本是哪个？", "你要发的是哪个分支？", "请问你指的是哪个项目？", "这次要部署的版本号是多少？", "要发哪一版？", "请告诉我要发布哪个版本？", "分支名是什么？"];
  const no = ["你说的哪个版本已经发了？", "你同意发哪个版本？", "哪个版本有问题？", "我要发哪个版本？", "我发布的是哪个版本？", "要删哪个分支？", "要发布哪个版本到生产？", "明天发哪个版本？", "要回滚到哪个版本？", "请确认版本", "请确认发布", "发布新版", "是要发布新版", "你要的是新版", "哪个版本由谁验收？", "要发哪个版本和哪个分支我都发"];
  expect(ok.filter(one => !onlyAsksWhich(one))).toEqual([]);
  expect(no.filter(one => onlyAsksWhich(one))).toEqual([]);
});

test("问的是哪一版验收过、发过，句号结尾也算在问，给出怎么改；原来的拦法不变", async () => {
  const x = await scene();
  for (const text of ["是下午的发布吗？早上的也要一起上吗？麻烦确认下测试环境验收通过的是哪一版。", "测试环境验收通过的是哪一版", "上次部署成功的是哪个版本。", "已经修好的是哪个分支，要一起发吗"]) {
    const said = await x.draft(text);
    expect([text, said]).toEqual([text, expect.stringContaining("交付尚未核实")]);
    expect([text, said]).toEqual([text, expect.stringMatching(retry)]);
  }
  expect(x.core.gate.open()).toEqual([]);
});

test("说了结果或答应了要做，后面再带一句问话，也不提这条路", async () => {
  const x = await scene();
  for (const text of ["已经部署好了，验收通过的是哪一版？", "测试环境验收通过了。要发布哪个版本？", "我已经发布成功的是哪一版", "修好了，是哪个分支？", "好的，马上发，要发哪个版本？", "我今晚部署。是哪一版？", "稍后给你发上去，要哪个分支？", "我会处理好的，你要哪一版？"]) {
    const said = await x.draft(text);
    expect([text, said]).toEqual([text, expect.stringContaining("没做")]);
    expect([text, said]).toEqual([text, expect.not.stringMatching(retry)]);
  }
  expect(x.core.gate.open()).toEqual([]);
});

for (const text of ["这次指的是哪个提交号？", "请问这次要发布的是哪个版本号？"])
  test("问哪个提交号、哪个版本号，和问哪个分支一样：出卡等主人点，发出去也还欠着：" + text, async () => {
    const x = await scene(), before = x.target();
    expect(await x.draft(text)).not.toContain("没做");
    expect(x.core.gate.row(1).state).toBe("card");
    expect(b.world.effects()).toHaveLength(0);
    await x.send();
    expect(b.world.effects()).toHaveLength(1);
    expect(x.now()).toEqual({ progress: "responded", matter: "open" });
    expect(x.target()).toEqual(before);
    expect(x.all("select * from jobs")).toEqual([]);
  });

test("带着提交号、版本号说结果、答应、改范围或夹别的，照旧拦住", async () => {
  const x = await scene();
  for (const text of ["已经发了这个提交号", "验收通过的是哪个版本号？", "已部署，是哪个提交号？", "我先发这个版本号", "我要发哪个版本号？", "好的，马上发，是哪个版本号？", "要回滚到哪个提交号？", "要发哪个版本号到生产？", "明天发哪个提交号？", "要不要换成别的版本号？", "哪个版本号同意上线？", "是哪个版本号，要不要一起发旧版？", "版本号是最新的", "哪个工单号？"]) {
    expect([text, onlyAsksWhich(text)]).toEqual([text, false]);
    expect([text, await x.draft(text)]).toEqual([text, expect.stringContaining("没做")]);
  }
  expect(x.core.gate.open()).toEqual([]);
  expect(x.now()).toEqual({ progress: "pending", matter: "open" });
});
