import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "../exam/bench.ts";
import { bindDraft, prepareDraft } from "./delivery.ts";
import { recordFacts } from "./store.ts";

let b: Bench;
afterEach(() => b?.dispose());

async function card() {
  b = await bench({ changes: {} as never });
  const { core, clock } = b, db = core.store;
  const origin = (await b.turn("other", "请部署 DEV", { name: "孟浩" })).mails[0];
  const job = 17, attempt = "try17", candidate = "c17", id = "d17", head = "a".repeat(40);
  core.chain.bind(origin, "job", job);
  const at = clock.now();
  const request = { source: "chat", target: { nodeId: "local", cwd: "/fixture" }, act: "A99",
    task: origin.body, original: origin.body, dispatch: "deploy", limit: "deploy", from: { byOwner: true }, args: {} };
  const identity = { delivery_id: id, rev: 1, attempt_id: attempt, candidate_id: candidate, created_at: at };
  db.insert("jobs", { id: job, kind: "code", task: "交付", by_owner: 1, state: "done", started_at: at, ended_at: at });
  db.insert("deliveries", { ...identity, job_id: job, kind: "change", source_key: "change:chat:A99", version: 4, phase: "delivered",
    request_json: JSON.stringify(request), outcome_json: JSON.stringify({ live: true, items: [] }), updated_at: at });
  db.insert("delivery_attempts", { ...identity, node_id: "local", job_ref: "J17", state: "delivered", updated_at: at,
    receipt_json: JSON.stringify({ agent: "codex", thread: "session", ok: true, said: "已交付" }) });
  db.insert("delivery_candidates", { ...identity, snapshot_json: JSON.stringify({ head, paths: [], commits: [{ oid: head }] }) });
  const turn = await b.turn("result", "已核实部署", { followsUp: true, name: "活 J17" });
  const text = "DEV 已核实", send = core.actions.get("send_message")!;
  let check = () => Promise.resolve<string | undefined>(undefined);
  send.mark = () => 1;
  send.moved = () => check();
  const plan = prepareDraft(core, { origin, job }, text);
  expect(plan).toBeDefined();
  core.gate.request("send_message", { to: origin.name, text }, turn, { ask: "确认草稿" });
  bindDraft(core, plan, turn, "send_message", 0);
  expect(core.gate.row(1).state).toBe("card");
  b.end();
  const message = (accountKey = "local") => recordFacts(db, [{
    v: 1, source: "inbox", kind: "chat", nativeId: "next", revision: "1", origin: "owner", actorKey: "local",
    recipientKey: origin.sender!, accountKey, chatKey: origin.channel, text: "我已回过", ref: "inbox:next",
    direction: "outgoing", occurredAt: at + 1, receivedAt: at + 1,
  }]);
  return { core, db, message, onMove(fn: typeof check) { check = fn; } };
}

for (const reason of ["newMail", "paused", "changed", "expired", "binding", "unknown", "target", "revoked"] as const)
  test(`R07/R14/R54 批准时已失效的待发稿不得执行：${reason}`, async () => {
    const { core, db, message } = await card();
    if (reason === "newMail") message();
    if (reason === "paused") db.run("update matters set state='paused'");
    if (reason === "changed") db.run("update deliveries set candidate_id='replaced' where job_id=17");
    if (reason === "expired") db.run("update grants set latest_at=? where id=1", core.clock.now());
    if (reason === "binding") db.run("delete from matter_sends");
    if (reason === "unknown") db.run("update matter_outbox set state='unknown'");
    if (reason === "target") db.run("update grants set args=? where id=1", JSON.stringify({ to: "另一人", text: "其他" }));
    if (reason === "revoked") db.run("update source_events set unavailable='revoked' where kind='chat'");
    expect(core.gate.approve(1)).toBe(false);
    await b.settle();
    expect(b.world.effects()).toHaveLength(0);
    expect(core.gate.row(1).state).toBe("void");
    expect(db.get("select state from matter_outbox")?.state).toBe(reason === "unknown" ? "unknown" : "stale");
    expect(db.all("select id from journal where action=1 and kind='start'")).toHaveLength(0);
    expect(core.gate.approve(1)).toBe(false);
    expect(db.all("select id from inbox where key like 'matter-recheck:%'")).toHaveLength(1);
  });

test("R07/R54 批准后拉取消息期间改口，领取前复核，断电后不重发", async () => {
  const { core, message, onMove } = await card();
  const wait = Promise.withResolvers<string | undefined>();
  onMove(() => wait.promise);
  expect(core.gate.approve(1)).toBe(true);
  message();
  wait.resolve(undefined);
  await b.settle();
  expect(core.gate.row(1).state).toBe("void");
  expect(b.world.effects()).toHaveLength(0);
  await b.reboot();
  expect(b.core.gate.approve(1)).toBe(false);
  expect(b.world.effects()).toHaveLength(0);
});

test("R07 发送前原渠道报错，不能把核实失败当成没变或沿用批准", async () => {
  const { core, onMove } = await card();
  onMove(async () => { throw Error("offline"); });
  core.gate.approve(1);
  await b.settle();
  expect(b.world.effects()).toHaveLength(0);
  expect(core.gate.row(1).state).toBe("void");
});

test("R14 另一账号新消息不作废本次草稿，同版有效批准只发送一次", async () => {
  const { core, message } = await card();
  message("elsewhere");
  expect(core.gate.approve(1)).toBe(true);
  await b.settle();
  expect(core.gate.approve(1)).toBe(false);
  expect(b.world.effects()).toHaveLength(1);
  expect(core.gate.row(1).state).toBe("done");
});

test("R54 重启后旧卡已被主人改口，未点卡也应自动撤回并保留一次复查", async () => {
  const { message } = await card();
  message();
  await b.reboot();
  const core = b.core;
  core.tick();
  expect(core.gate.row(1).state).toBe("void");
  expect(core.store.get("select state from matter_outbox")?.state).toBe("stale");
  expect(core.store.all("select id from inbox where key like 'matter-recheck:%'")).toHaveLength(1);
  expect(b.world.effects()).toHaveLength(0);
});

test("R07 新禁令使已有草稿失效，不沿用先前批准", async () => {
  const { core } = await card();
  core.gate.forbid("send_message", { to: "孟浩" }, "不要发给他", await b.turn("owner", "不要发给他"));
  b.end();
  expect(core.gate.approve(1)).toBe(false);
  await b.settle();
  expect(core.gate.row(1).state).toBe("void");
  expect(b.world.effects()).toHaveLength(0);
});

test("R56 主人已在原会话交代结果，批准时最后拉取原件使待发稿失效，不能沿用同意", async () => {
  const { core, db } = await card();
  const checks: Array<boolean | undefined> = [];
  core.actions.get("send_message")!.moved = async (_args, _mark, managed) => {
    checks.push(managed);
    return managed ? "主人自己在那边说了话，多半已经回过了" : undefined;
  };
  core.gate.approve(1);
  await b.settle();
  expect(checks).toEqual([true]);
  expect(b.world.effects()).toHaveLength(0);
  expect(core.gate.row(1).state).toBe("void");
  expect(db.get("select state from matter_outbox")?.state).toBe("stale");
  expect(db.all("select * from grants where state='agreed'")).toHaveLength(0);
  expect(db.all("select * from source_events where kind='receipt'")).toHaveLength(0);
  core.tick();
  await b.reboot();
  expect(b.core.gate.approve(1)).toBe(false);
  expect(b.world.effects()).toHaveLength(0);
});

test("R56 已有主人回信时即使还没点头，重复巡视也只保留一次重核", async () => {
  const { core, db, message } = await card();
  message();
  core.tick();
  core.tick();
  expect(core.gate.row(1).state).toBe("void");
  expect(core.gate.approve(1)).toBe(false);
  expect(db.all("select id from inbox where key like 'matter-recheck:%'")).toHaveLength(1);
  expect(db.all("select id from journal where action=1 and kind='start'")).toHaveLength(0);
  expect(b.world.effects()).toHaveLength(0);
});

test("R03/R56 主人从另一个会话独立通知孟浩后，旧稿不可发送，按同一责任核销", async () => {
  const { core, db } = await card();
  const origin = db.get("select * from inbox where who='other'")!;
  const t = await b.turn("feed", "主人自己说：DEV 已部署");
  const [sourceId] = recordFacts(db, [{ v: 1, kind: "chat", origin: "owner", direction: "outgoing",
    actorKey: "local", source: "inbox", accountKey: "local", chatKey: "另一个会话", recipientKey: origin.sender,
    occurredAt: core.clock.now() + 1000, receivedAt: core.clock.now() + 1000, text: "DEV 已部署",
    nativeId: "cross-chat", ref: "inbox:cross-chat", revision: "1" }], { inboxIds: [t.mails[0].id] });
  const id = db.get("select canonical_id from matter_refs")!.canonical_id;
  const { viewText } = await import("../view.ts");
  expect(viewText(core, t)).toContain(id);
  const { buildTools } = await import("../tools.ts");
  const tool = buildTools(core).find(o => o.name === "update_matter")!;
  const result = await tool.execute("notify", { operation: "notify", sourceId, matterId: id, reason: "已告知本人此次部署结果" }, undefined, undefined, undefined as never);
  expect(JSON.stringify(result.content)).not.toContain("没做");
  expect(db.get("select progress from matter_obligations")?.progress).toBe("notified");
  expect(core.gate.approve(1)).toBe(false);
  expect(db.get("select state from matters")?.state).toBe("closed");
  expect(b.world.effects()).toHaveLength(0);
});

test("R30/R54 发送结果未知时先对账，模拟重启和迟到成功只能核销一次", async () => {
  const { core, db } = await card();
  core.journal.add("start", { action: 1, text: "原稿发送" });
  core.journal.add("unclear", { action: 1, text: "回执丢失" });
  db.run("update grants set state='unclear' where id=1");
  core.tick();
  expect(db.get("select state from matter_outbox")?.state).toBe("unknown");
  await b.reboot();
  expect(b.core.store.get("select state from matters")?.state).toBe("open");
  b.core.journal.receipt(1, undefined, { ok: true, text: "查到原回执" });
  b.core.store.run("update grants set state='done' where id=1");
  b.core.tick(); b.core.tick();
  expect(b.core.store.get("select progress from matter_obligations")?.progress).toBe("notified");
  expect(b.core.store.all("select * from source_events where kind='receipt'")).toHaveLength(1);
  expect(b.world.effects()).toHaveLength(0);
});
