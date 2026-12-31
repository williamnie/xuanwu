import { afterEach, expect, test } from "bun:test";
import { type Bench, bench } from "./bench.ts";
import { buildTools } from "../tools.ts";
import { recordFacts } from "../matters/store.ts";
import { scope } from "../matters/delivery.ts";
import type { ChatFact } from "../matters/contracts.ts";

let b: Bench;
afterEach(() => b?.dispose());

async function batch(owner = false) {
  b = await bench();
  const turn = await b.turn(owner ? "feed" : "other", owner ? "明天我发合同，后天我给图" : "查合同。查图片。");
  const core = b.core, db = core.store, mail = turn.mails[0], at = b.clock.now();
  const fact = (nativeId: string, extra: Partial<ChatFact> = {}): ChatFact => ({
    v: 1, source: "inbox", accountKey: "local", nativeId, revision: "1", kind: "chat", chatKey: mail.channel,
    actorKey: owner ? "local" : mail.sender!, recipientKey: owner ? "fake:孟浩" : "local", origin: owner ? "owner" : "other",
    occurredAt: at, receivedAt: at, ref: "inbox:" + nativeId, text: mail.body, direction: owner ? "outgoing" : "incoming", ...extra,
  });
  const [a, z] = recordFacts(db, [fact("e1"), fact("e2")], { inboxIds: [mail.id] });
  const tools = buildTools(core);
  const use = async (name: string, args: object) => {
    const result = await tools.find(t => t.name === name)!.execute(crypto.randomUUID(), args as never, undefined, undefined, undefined as never);
    return (result.content[0] as { text: string }).text;
  };
  const track = async (sourceId: number, goal: string, more = {}) => {
    const out = await use("update_matter", { operation: "track", sourceId, goal, reason: "跟进原件", ...more });
    expect(out).toContain("已记录事项");
    return out.match(/matter:v1:[0-9a-f]+/)![0];
  };
  const save = (title: string, sourceId?: number, id?: string) =>
    use("save_todo", { title, want: title, next: "wait_for", next_step: "核对结果", ...(sourceId ? { sourceId } : {}), ...(id ? { id } : {}) });
  const linked = (kind: string) => b.core.store.all(`select l.entity_id id,m.goal from matter_links l join matters m on m.id=l.matter_id
    where l.entity_type=? and l.role='owner' and l.to_rev is null order by id,m.goal`, kind);
  return { a, z, core, db, turn, mail, fact, use, save, track, linked };
}

test("同秒同批先办 E1 再办 E2，首次建待办和派工不能把 E2 提前并入 E1", async () => {
  const x = await batch();
  const first = await x.track(x.a, "合同");
  expect(await x.save("合同")).toContain("T1");
  expect(await x.use("job_research", { task: "核对合同", todo: "T1" })).toContain("J1");
  expect(x.db.all("select source_id from matter_events")).toEqual([{ source_id: x.a }]);
  const second = await x.track(x.z, "图片");
  expect(second).not.toBe(first);
  expect(await x.save("图片")).toContain("T2");
  expect(await x.use("job_research", { task: "核对图片", todo: "T2" })).toContain("J2");
  for (const kind of ["todo", "job"]) expect(x.linked(kind)).toEqual([{ id: "1", goal: "合同" }, { id: "2", goal: "图片" }]);
  expect(scope(x.core, { origin: x.mail, job: 1, todo: 1 })).toBe(first);
  expect(scope(x.core, { origin: x.mail, job: 2, todo: 2 })).toBe(second);
  expect(scope(x.core, { origin: x.mail, job: 1, todo: 2 })).toBeUndefined();
  b.end();
  b.world.jobs.get("J1")!.finish(true, "合同核对完成");
  x.core.requester.accept(1);
  expect(x.db.all("select progress from matter_obligations order by request_id")).toEqual([{ progress: "delivered" }, { progress: "pending" }]);
});

test("先登记两件再倒序建同名待办，重启后批准也按 T 找回原件，未指定时不能猜", async () => {
  const x = await batch();
  await x.track(x.a, "合同");
  await x.track(x.z, "图片");
  expect(await x.save("不明确")).toContain("没做");
  expect(await x.use("job_research", { task: "不明确" })).toContain("没做");
  expect(x.db.all("select id from jobs")).toEqual([]);
  expect(await x.save("核对", x.z)).toContain("T1");
  expect(await x.save("核对", x.a)).toContain("T2");
  expect(await x.save("核对", x.z)).toContain("T1");
  expect(await x.save("更新错单", x.z, "T2")).toContain("没做");
  expect(x.linked("todo")).toEqual([{ id: "1", goal: "图片" }, { id: "2", goal: "合同" }]);
  for (const id of [1, 2]) expect(await x.use("job_code", { task: "做第" + id + "件", todo: "T" + id })).not.toContain("没做");
  b.end();
  await b.reboot();
  for (const id of [2, 1]) {
    expect(b.core.gate.approve(id)).toBe(true);
    await b.pass(6);
  }
  expect(x.linked("job")).toEqual([{ id: "1", goal: "合同" }, { id: "2", goal: "图片" }]);
  expect(b.world.effects()).toEqual([]);
});

test("本人在聊天里承诺的事从 feed 追到对应待办，不能作为主人的操作授权", async () => {
  const x = await batch(true);
  await x.track(x.a, "给合同");
  await x.track(x.z, "给图");
  expect(await x.save("给图", x.z)).toContain("T1");
  expect(x.linked("todo")).toEqual([{ id: "1", goal: "给图" }]);
  expect(x.db.all("select by_owner from todos")).toEqual([{ by_owner: 0 }]);
  expect(x.core.gate.open()).toHaveLength(0);
});

test("合批原件绑定拒绝另一个回合、代发、被撤回或其他账号的来源", async () => {
  const x = await batch();
  await x.track(x.a, "合同");
  const [foreign] = recordFacts(x.db, [x.fact("outside")]);
  const [delegated] = recordFacts(x.db, [x.fact("sent", { origin: "delegated", direction: "outgoing" })], { inboxIds: [x.mail.id] });
  expect(await x.save("另一个回合", foreign)).toContain("没做");
  expect(await x.save("代发", delegated)).toContain("没做");
  x.db.run("update source_events set unavailable='revoked' where id=?", x.a);
  expect(await x.save("已撤回", x.a)).toContain("没做");
  const [other] = recordFacts(x.db, [x.fact("other", { accountKey: "other" })], { inboxIds: [x.mail.id] });
  expect(await x.save("其他账号", other)).toContain("没做");
  expect(x.db.all("select id from todos")).toEqual([]);
});

test("同一原件可有两项责任，明确指定补充到原事项才会合并第二条原件", async () => {
  const x = await batch();
  const id = await x.track(x.a, "合同");
  expect(await x.track(x.a, "合同附录")).toBe(id);
  expect(await x.track(x.z, "图片", { matterId: id })).toBe(id);
  expect(await x.save("合并核实", x.a)).toContain("T1");
  expect(x.db.all("select distinct matter_id from matter_events")).toHaveLength(1);
  expect(x.db.all("select request_id from matter_obligations order by request_id"))
    .toEqual([{ request_id: x.a }, { request_id: x.a }, { request_id: x.z }]);
  expect(x.linked("todo")).toEqual([{ id: "1", goal: "合同" }]);
});

test("同批中对方先说、主人自己答应后续，只跟进已核实本人原话，不把外人当授权人", async () => {
  const x = await batch();
  const own = x.fact("owner", { origin: "owner", direction: "outgoing", actorKey: "local", recipientKey: x.mail.sender! });
  const [mine, stranger] = recordFacts(x.db, [own, { ...own, nativeId: "other", recipientKey: "fake:不同人" }], { inboxIds: [x.mail.id] });
  await x.track(mine, "明早给图");
  await x.track(stranger, "给另一个人");
  expect(await x.save("不同收件人", stranger)).toContain("没做");
  expect(await x.save("给图", mine)).toContain("T1");
  expect(x.linked("todo")).toEqual([{ id: "1", goal: "明早给图" }]);
  expect(x.db.all("select by_owner from todos")).toEqual([{ by_owner: 0 }]);
  expect(x.db.all("select * from journal where text='request:T1'")).toEqual([]);
  expect(x.core.gate.open()).toEqual([]);
});

test("群聊本人承诺未点名，保留待核实原件和内部待办，不生成发信责任", async () => {
  const x = await batch(true);
  const [sourceId] = recordFacts(x.db, [x.fact("group", { recipientKey: null })], { inboxIds: [x.mail.id] });
  expect(await x.use("update_matter", { sourceId, goal: "稍后核对", reason: "群里没点名", operation: "track" })).toContain("尚需核对");
  expect(await x.save("核对群里的事情", sourceId)).toContain("T1");
  expect(x.linked("todo")).toEqual([{ id: "1", goal: "稍后核对" }]);
  expect(x.db.all("select id from matter_obligations")).toEqual([]);
  expect(x.db.get("select next_at from matters")!.next_at).toBeGreaterThan(x.core.clock.now());
  expect(x.core.gate.open()).toEqual([]);
});

test("同批逐条认领后两次保存完全同名的待办，幂等键不得跨原件复用", async () => {
  const x = await batch();
  await x.track(x.a, "合同");
  expect(await x.save("核对")).toContain("T1");
  await x.track(x.z, "图片");
  expect(await x.save("核对")).toContain("T2");
  expect(x.linked("todo")).toEqual([{ id: "1", goal: "合同" }, { id: "2", goal: "图片" }]);
});

test("同一合批包含两条实际归属不同账号的原件，即使登记过也不把待办挂给混合账号", async () => {
  const x = await batch();
  const [other] = recordFacts(x.db, [x.fact("different", { accountKey: "other" })], { inboxIds: [x.mail.id] });
  await x.track(other, "合同");
  expect(await x.save("另一个账号", other)).toContain("没做");
  expect(x.db.all("select id from todos")).toEqual([]);
});

test("合批两项工作经工具提交相同说明，只替主人批准的那一项派工", async () => {
  const x = await batch();
  for (const [source,title] of [[x.a,"检查合同页"],[x.z,"检查图片页"]] as const) {
    await x.track(source,title);
    expect(await x.save(title,source)).toContain("待办");
  }
  for (const todo of ["T1","T2","T1"]) await x.use("job_code",{todo,task:"按原件修复页面"});
  expect(x.core.gate.open().map(r=>r.todo).sort()).toEqual([1,2]);
  expect(x.core.gate.approve(2)).toBe(true);
  await b.settle();
  expect(x.db.all("select todo from jobs")).toEqual([{todo:2}]);
  expect(x.core.gate.row(1).state).toBe("card");
  expect(x.linked("job")).toEqual([{id:"1",goal:"检查图片页"}]);
});
