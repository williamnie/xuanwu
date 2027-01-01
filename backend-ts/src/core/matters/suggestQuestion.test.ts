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
