import { afterEach, expect, test } from "bun:test";
import type { Bench } from "../exam/bench.ts";
import { chatDesk } from "../exam/chatDesk.ts";

let b: Bench;
afterEach(() => b?.dispose());
const question = { text: "甲想把 v2 也一起发，原来只说发新版。要加进来吗？", about: "发布范围", choices: ["一起发", "只发新版"] };

/** 对方在原请求之后又提了一个想法，主脑记成了建议，还没有人同意。 */
async function scene(more: string[] = []) {
  const x = await chatDesk(); b = x.b;
  const { ids: [first] } = await x.receive(["帮我把新版部署到测试环境。"]);
  await x.track(first, "发布新版", { environment: "TEST" });
  await x.save("发布新版", { sourceId: first });
  const { ids: [idea, ...rest] } = await x.receive(["v2 也一起发吧", ...more]);
  const matterId = "matter:v1:" + x.db.get("select lower(hex(id)) id from matters")!.id;
  expect(await x.use("update_matter", { operation: "suggest", sourceId: idea, matterId, rev: 1, goal: "发布新版和 v2", reason: "对方想加范围" })).not.toContain("没做");
  const scope = () => ({ matters: x.all("select id,state,rev,goal from matters"), owed: x.all("select * from matter_obligations"), target: x.all("select * from matter_delivery_targets"), grants: x.all("select * from grants"), jobs: x.all("select * from jobs"), adopted: x.all("select source_id from matter_intents where operation='adopt'") });
  return { ...x, first, idea, rest, scope };
}

test("拿还没同意的建议去绑定提问或新待办，仍然拒绝，说清是什么和下一步；什么都没变", async () => {
  const x = await scene(), before = x.snapshot();
  for (const said of [await x.use("ask_owner", { ...question, sourceId: x.idea }), await x.use("tell_owner", { ...question, reply: "choose", sourceId: x.idea }), await x.save("发布 v2", { sourceId: x.idea })]) {
    expect(said).toContain("没做");
    expect(said).toContain("E" + x.idea);
    expect(said).toContain("建议");
    expect(said).toMatch(/ask_owner.*(?:去掉|不填).*sourceId/su);
    expect(said.length).toBeLessThan(200);
  }
  expect(x.snapshot()).toEqual(before);
});

test("照提示去问，只是多一道等主人选的题：范围、目标、批准和活都不动，建议也没变成同意", async () => {
  const x = await scene(), before = x.scope();
  expect(await x.use("ask_owner", question)).not.toContain("没做");
  expect(x.db.get("select next_kind,state,by_owner from todos where id=2")).toMatchObject({ next_kind: "ask_owner", state: "open", by_owner: 0 });
  expect(x.scope()).toEqual(before);
});

test("这一轮还有别的原件时，不让它去掉编号：那样会挂错事。改成先如实告诉主人", async () => {
  const x = await scene(["帮我核对合同"]);
  await x.track(x.rest[0], "核对合同");
  const before = x.scope(), said = await x.use("ask_owner", { ...question, sourceId: x.idea });
  expect(said).toContain("建议");
  expect(said).not.toMatch(/去掉|不填/);
  expect(said).toMatch(/tell_owner.*just_fyi/su);
  expect(await x.use("tell_owner", { text: question.text, reply: "just_fyi", sourceId: x.idea })).not.toContain("没做");
  expect(x.scope()).toEqual(before);
  expect(x.all("select id from todos")).toHaveLength(1);
});

test("不是建议的，还是原来那句话", async () => {
  const x = await scene(), { ids: [thanks] } = await x.receive(["谢谢"]);
  await x.use("update_matter", { operation: "ignore", sourceId: thanks, reason: "客气话" });
  const said = await x.use("ask_owner", { ...question, sourceId: thanks });
  expect(said).toContain("没做");
  expect(said).not.toContain("建议");
});

/** 这道题挂在哪几件事名下。 */
const under = (x: Awaited<ReturnType<typeof scene>>, todo: number) => x.all(`select m.goal from matter_links l join matters m on m.id=l.matter_id where l.entity_type='todo' and l.to_rev is null and l.entity_id='${todo}'`).map(row => row.goal);

test("同一轮既有变更建议又有别的请求，不填编号就不收，不猜是问哪件；什么都没变", async () => {
  for (const mode of ["登记了", "还没登记", "先登记后建议"] as const) {
    const x = await scene(mode === "先登记后建议" ? [] : ["帮我核对合同"]);
    if (mode === "登记了") await x.track(x.rest[0], "核对合同");
    if (mode === "先登记后建议") {
      const { ids: [other, idea] } = await x.receive(["帮我核对合同", "v3 也一起发吧"]);
      await x.track(other, "核对合同");
      const matterId = "matter:v1:" + x.db.get("select lower(hex(id)) id from matters where goal='发布新版'")!.id;
      expect(await x.use("update_matter", { operation: "suggest", sourceId: idea, matterId, rev: 1, goal: "再加 v3", reason: "对方想加范围" })).not.toContain("没做");
    }
    const before = x.snapshot();
    for (const said of [await x.use("ask_owner", question), await x.use("tell_owner", { ...question, reply: "choose" }), await x.use("ask_owner", { text: "合同什么时候核对？", about: "核对合同", choices: ["现在", "晚点"] })]) {
      expect([mode, said]).toEqual([mode, expect.stringContaining("没做")]);
      expect([mode, said]).toEqual([mode, expect.stringMatching(/sourceId/)]);
      expect(said.length).toBeLessThan(200);
    }
    expect([mode, x.snapshot()]).toEqual([mode, before]);
    expect(x.told()).toEqual([]);
    b.dispose();
  }
  b = undefined as never;
});

test("填了那件请求自己的编号就能问，同一条能问两道不同的题，都挂在它自己名下；建议仍没变成同意", async () => {
  const x = await scene(["帮我核对合同"]), [other] = x.rest;
  await x.track(other, "核对合同");
  const before = x.scope();
  expect(await x.use("ask_owner", { text: "合同什么时候核对？", about: "时间", choices: ["现在", "晚点"], sourceId: other })).not.toContain("没做");
  expect(await x.use("ask_owner", { text: "合同核对哪一份？", about: "哪一份", choices: ["上周那份", "新的那份"], sourceId: other })).not.toContain("没做");
  expect([under(x, 2), under(x, 3)]).toEqual([["核对合同"], ["核对合同"]]);
  expect(x.scope()).toEqual(before);
});

test("别的原件只是客气话，或就是这件事的补充，照旧能问，题挂在原来那件事名下", async () => {
  for (const mode of ["客气话", "补充"] as const) {
    const x = await scene([mode === "客气话" ? "谢谢" : "标题是蓝色那版"]), [other] = x.rest;
    if (mode === "客气话") await x.use("update_matter", { operation: "ignore", sourceId: other, reason: "客气话" });
    // 有建议在等主人定，程序不收补充，这里直接摆成已经归到同一件事的样子。
    else x.db.run("insert into matter_events(matter_id,source_id,seq,kind,basis_ref,status) select matter_id,?,seq+1,kind,basis_ref,'processed' from matter_events order by seq desc limit 1", other);
    const before = x.scope();
    expect([mode, await x.use("ask_owner", question)]).toEqual([mode, expect.not.stringContaining("没做")]);
    expect([mode, under(x, 2)]).toEqual([mode, ["发布新版"]]);
    expect(x.scope()).toEqual(before);
    b.dispose();
  }
  b = undefined as never;
});
