import { afterEach, expect, test } from "bun:test";
import type { Bench } from "../exam/bench.ts";
import { chatDesk } from "../exam/chatDesk.ts";
import { prepareDraft } from "./delivery.ts";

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

for (const text of ["要发布哪个版本？", "收到，要发布哪个版本？", "你好，想确认一下，是发最新的 main 吗？", "是哪个项目的新版？", "版本号是多少？是哪个分支？"])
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

for (const text of ["已核实并部署成功。", "已经发了 v2，要回滚吗？", "部署好了，你验收一下可以吗？", "我先发 v2 可以吗？", "改成发到生产可以吗？", "要不要发到生产？", "发到开发还是测试？", "换成 v3 行吗？", "另外要不要顺便开权限？", "好的，马上发", "还没发布，晚点给你", "收到", "要发布哪个版本？我这边先部署 v2。", "哪个版本同意上线？", "账号密码是多少？", "明天发可以吗？"])
  test("不只是在问清楚的，仍要先有核实过的交付：" + text, async () => {
    const x = await scene("帮我把新版部署到测试环境。", { environment: "TEST" });
    const other = text === "发到开发还是测试？";
    expect([text, await x.draft(text)]).toEqual([text, expect.stringContaining("没做")]);
    expect(other || x.core.gate.open().length === 0).toBe(true);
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
