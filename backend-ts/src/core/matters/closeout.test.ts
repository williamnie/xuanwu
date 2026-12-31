import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "../exam/bench.ts";
import { buildTools } from "../tools.ts";
import { viewText } from "../view.ts";
import { recordFacts } from "./store.ts";
import type { ChatFact } from "./contracts.ts";

let b: Bench;
afterEach(() => b?.dispose());
async function use(name: string, args: object) {
  const tool = buildTools(b.core).find(t => t.name === name)!;
  return ((await tool.execute("t", args as never, undefined, undefined, undefined as never)).content[0] as { text: string }).text;
}
const draft = (obligationId?: string) => use("draft_reply", { text: "已核实", reply_text: "已完成，请验收。", obligationId });
const change = (args: object) => use("update_matter", { reason: "核对原话", ...args });
const fact = (nativeId: string, text: string, other?: Partial<ChatFact>): ChatFact => ({
  v: 1, source: "inbox", kind: "chat", nativeId, revision: "1", origin: "other", actorKey: "fake:张三",
  recipientKey: "local", accountKey: "local", chatKey: "工作单聊", text, ref: "inbox:" + nativeId,
  direction: "incoming", occurredAt: b.clock.now(), receivedAt: b.clock.now(), ...other,
});

async function start(text = "请部署 DEV") {
  b = await bench({ changes: {} as never });
  const t = await b.turn("other", text), { core } = b, db = core.store;
  const [sourceId] = recordFacts(db, [fact("req", text, { segments: text.split("。").map((text, i) => ({ text, id: String(i+1) })) })],
    { inboxIds: [t.mails[0].id] });
  const accept = async (job = 17, original = text, dispatch = "deploy") => {
    core.requester.bindTurn(t);
    core.requester.bindJob(job, { turn: t.id });
    const at = b.clock.now(), head = "a".repeat(40);
    const request = { source: "chat", target: { nodeId: "local", cwd: "/fixture" }, act: "A" + (job + 100),
      task: original, original, dispatch, limit: dispatch, from: { byOwner: true }, args: {} };
    const identity = { delivery_id: "d" + job, rev: 1, attempt_id: "a" + job, candidate_id: "c" + job, created_at: at };
    db.insert("jobs", { id: job, kind: "code", task: original, by_owner: 1, state: "done", started_at: at, ended_at: at });
    db.insert("deliveries", { ...identity, job_id: job, kind: "change", source_key: "change:chat:A" + job, version: 4, phase: "delivered",
      request_json: JSON.stringify(request), outcome_json: JSON.stringify({ live: dispatch === "deploy", items: [] }), updated_at: at });
    db.insert("delivery_attempts", { ...identity, node_id: "local", job_ref: "J" + job, state: "delivered", updated_at: at,
      receipt_json: JSON.stringify({ agent: "codex", thread: "session", ok: true, said: "已交付" }) });
    db.insert("delivery_candidates", { ...identity, snapshot_json: JSON.stringify({ head, paths: [], commits: [{ oid: head }] }) });
    await result(job);
  };
  const result = async (job = 17) => {
    const turn = await b.turn("result", "核实完毕", { followsUp: true, name: "活 J" + job });
    turn.channel = turn.mails[0].channel = "code";
    viewText(core, turn);
  };
  const owner = async (text = "已部署 DEV，请验收。") => {
    const t = await b.turn("feed", text);
    const [sourceId] = recordFacts(db, [fact("cross", text, { origin: "owner", direction: "outgoing", actorKey: "local",
      recipientKey: "fake:张三", chatKey: "另一会话", occurredAt: b.clock.now()+1 })], { inboxIds: [t.mails[0].id] });
    return change({ operation: "notify", sourceId, matterId: db.get("select canonical_id from matter_refs")!.canonical_id });
  };
  return { db, core, accept, result, owner, sourceId };
}

for (const mode of ["先回", "失败", "免回", "改稿", "迟到", "缺页", "跨会话", "群闲聊", "推送", "源分支", "撤回"] as const)
  test("#50 通过原请求、真实工具和假渠道核对" + mode, async () => {
    const { core, db, accept, result, owner } = await start();
    await accept(17, mode === "源分支" ? "从 app-dev 合入 main，发布到正式环境" : mode === "推送" ? "推送 main" : "请部署 DEV",
      mode === "推送" ? "push" : "deploy");
    if (mode === "失败") core.actions.get("send_message")!.refuse = () => "模拟拒收";
    if (mode === "先回") await owner();
    else if (mode === "免回") await use("tell_owner", { reply: "just_fyi", when: "skip" });
    else {
      if (mode === "缺页") recordFacts(db, [], { offset: { previous: null, next: {
        source: "inbox", accountKey: "local", objectKey: "工作单聊", gap: "缺页", cursor: null, coveredThrough: null } } });
      await draft();
    }
    const progress = () => db.get("select progress from matter_obligations")!.progress;
    expect(db.all("select * from source_events where kind='delivery'")).toHaveLength(1);
    expect(b.world.effects()).toHaveLength(0);
    if (mode === "先回" || mode === "免回") {
      expect(progress()).toBe(mode === "先回" ? "notified" : "waived");
      expect(db.get("select state from matters")!.state).toBe("closed");
      return;
    }
    expect(progress()).toBe("delivered");
    if (mode === "失败" || mode === "缺页") {
      expect(core.gate.open()).toHaveLength(0);
      expect(db.get("select next_at from matters")!.next_at).toBeGreaterThan(0);
      return;
    }
    expect(db.all("select * from matter_sends")).toHaveLength(1);
    b.end();
    if (mode === "改稿") {
      expect(core.gate.decline(1)).toBe(true);
      core.tick();
      await result();
      await use("draft_reply", { text: "改写", reply_text: "新版本已上线。" });
      expect(core.gate.open()).toHaveLength(1);
      return;
    }
    if (mode === "迟到") {
      core.journal.add("start", { action: 1, text: "原稿" });
      core.journal.add("unclear", { action: 1, text: "未知" });
      db.run("update grants set state='unclear' where id=1");
      core.tick();
      await owner();
      expect(db.get("select state from matters")!.state).toBe("open");
      core.journal.receipt(1, undefined, { ok: true, text: "收到" });
      db.run("update grants set state='done' where id=1");
    } else {
      if (mode === "撤回") core.chain.receive(fact("req", "", { revision: "2", unavailable: "deleted" }));
      if (mode === "跨会话") core.chain.receive(fact("owner", "已部署 DEV", { origin: "owner", direction: "outgoing",
        actorKey: "local", recipientKey: "fake:张三", chatKey: "另一会话", occurredAt: b.clock.now()+1 }));
      if (mode === "群闲聊") core.chain.receive(fact("lunch", "吃什么", { actorKey: "无关人员" }));
      const block = mode === "跨会话" || mode === "撤回";
      expect(core.gate.approve(1)).toBe(!block);
      await b.settle();
      expect(b.world.effects()).toHaveLength(block ? 0 : 1);
      if (block) return;
    }
    core.tick();
    expect(db.get("select state from matters where last_seq=decided_seq")?.state).toBe("closed");
    expect(progress()).toBe("notified");
  });

test("R53 同一原件两项交付各自改期、审批、核销，重放不叠加", async () => {
  const { core, db, accept, sourceId } = await start("请部署 DEV。再上 STAGING");
  for (const [segmentId, environment] of [["1","DEV"], ["1","DEV"], ["2","STAGING"]]) {
    await change({ sourceId, operation: "track", segmentId, goal: "上" + environment, environment });
  }
  const rows = () => db.all("select * from matter_obligations order by rowid");
  expect(rows().map(o => o.segment_id)).toEqual(["1", "2"]);
  await change({ sourceId, operation: "reschedule", obligationId: rows()[1].id, dueWords: "周五" });
  expect(rows().map(o => o.due_words)).toEqual([null, "周五"]);
  await accept(17, "请部署 DEV");
  expect(rows().map(o => o.progress)).toEqual(["delivered", "pending"]);
  await draft(rows()[0].id);
  expect(core.gate.approve(1)).toBe(true);
  await b.settle(); core.tick();
  expect(rows().map(o => o.progress)).toEqual(["notified", "pending"]);
  expect(db.get("select state from matters")!.state).toBe("open");
  await accept(18, "请部署 STAGING");
  await draft(rows()[1].id);
  expect(core.gate.approve(2)).toBe(true);
  await b.settle(); core.tick();
  expect(rows().map(o => o.progress)).toEqual(["notified", "notified"]);
  expect(db.get("select state from matters")!.state).toBe("closed");
});

test("普通主人承诺能按原件兑现，收到不等于兑现", async () => {
  b = await bench();
  const db = b.core.store;
  const update = async (operation: string, text: string) => {
    const turn = await b.turn("feed", text);
    const [sourceId] = recordFacts(db, [fact(operation, text, { origin: "owner", direction: "outgoing", actorKey: "local",
      recipientKey: "fake:张三" })], { inboxIds: [turn.mails[0].id] });
    await change({ operation, goal: "给样片", sourceId, matterId: db.get("select canonical_id from matter_refs")?.canonical_id });
  };
  await update("track", "明早发给你样片");
  await update("respond", "收到");
  expect(db.get("select state from matters")!.state).toBe("open");
  await update("notify", "这是给你的样片，请查收");
  expect(db.get("select state from matters")!.state).toBe("closed");
});

test("主人改范围需新版本，新回合可暂停、恢复、办完结单", async () => {
  const { db, sourceId } = await start();
  await change({ sourceId, operation: "track", goal: "发 DEV" });
  const matterId = db.get("select canonical_id from matter_refs")!.canonical_id;
  for (const [operation, goal] of [["adopt", "只查线上版本"], ["pause", "暂停"], ["resume", "继续"], ["resolve", "我办完了"]]) {
    await b.turn("owner", goal);
    await change({ operation, goal, matterId });
  }
  expect(db.get("select state,rev from matters")).toEqual({ state: "closed", rev: 2 });
  expect(db.all("select * from matter_intents").length).toBeGreaterThanOrEqual(4);
});

test("R07 只暂缓指定项目，闲聊和转述不拦卡，暂缓后旧批准不能开工", async () => {
  b = await bench();
  const { core } = b, db = core.store;
  for (const text of ["A 部署 DEV", "B 部署 TEST"]) {
    const t = await b.turn("other", text);
    const f = fact(text, text);
    core.chain.receive(f); core.chain.associate(t.mails[0].id, [f]); core.requester.bindTurn(t);
    db.insert("grants", { action: "job_code", kind: "once", state: "card", cause: JSON.stringify({ from: "other", turn: t.id,
      mails: [t.mails[0].id] }), args: JSON.stringify({ task: text, then: "deploy" }), created_at: b.clock.now(), updated_at: b.clock.now() });
  }
  const held = () => db.all("select held from grants order by id").map(r => r.held);
  for (const text of ["等一下我发你截图", "昨天 A 先别部署，现在继续"]) core.chain.receive(fact(text, text));
  expect(held()).toEqual([0,0]);
  core.chain.receive(fact("hold", "A 先别部署，B 继续"));
  expect(held()).toEqual([1,0]);
  expect(core.gate.approve(1)).toBe(false);
  expect(core.gate.row(2).state).toBe("card");
});

test("R16 主人承诺暂未识别到对端时留复查，不猜收件人", async () => {
  b = await bench();
  const { core } = b, db = core.store;
  const t = await b.turn("feed", "明早把样片给你");
  const [sourceId] = recordFacts(db,[fact("unknown", t.mails[0].body, {
    origin: "owner", direction: "outgoing", actorKey: "local", recipientKey: null,
  })],{ inboxIds: [t.mails[0].id] });
  const result = await change({ sourceId, operation: "track", goal: "给样片", dueWords: "明早" });
  expect(result).toContain("核对当事人");
  expect(db.get("select next_at from matters")?.next_at).toBeGreaterThan(b.clock.now());
  expect(db.all("select * from matter_obligations")).toHaveLength(0);
  expect(core.gate.open()).toHaveLength(0);
});

test("R16 对方的承诺记录为等对方，只能用来自同账号当事人的履约核销", async () => {
  const { db, sourceId } = await start("明早把样片给你");
  await change({ sourceId, operation: "track", goal: "等张三给样片", waitingForPeer: true });
  expect(db.get("select responsible_key from matter_obligations")?.responsible_key).toBe("fake:张三");
  const matterId = db.get("select canonical_id from matter_refs")!.canonical_id;
  for (const actorKey of ["fake:李四", "fake:张三"]) {
    const t = await b.turn("other", "这是样片", { name: actorKey.slice(5) });
    const [sourceId] = recordFacts(db,[fact(actorKey,t.mails[0].body,{ actorKey })],{ inboxIds:[t.mails[0].id] });
    await change({ matterId, sourceId, operation: "fulfilled" });
    expect(db.get("select state from matters")!.state).toBe(actorKey === "fake:张三" ? "closed" : "open");
  }
  expect(b.world.effects()).toHaveLength(0);
});

test("R53 普通问答也要按分句逐张确认，批准其一不能撤销另一张", async () => {
  const { db, core, sourceId } = await start("几点开会。会议室在哪");
  for (const [segmentId,goal] of [["1","说时间"],["2","说地点"]])
    await change({ sourceId, segmentId, goal, operation:"track" });
  const obs = () => db.all("select id,progress from matter_obligations order by rowid");
  for (const [i, ob] of obs().entries()) {
    await use("draft_reply",{ obligationId: ob.id, text: "请确认", reply_text: i ? "A会议室" : "15点" });
  }
  expect(core.gate.open().map(g => g.state)).toEqual(["card","card"]);
  expect(b.world.effects()).toHaveLength(0);
  expect(core.gate.approve(2)).toBe(true);
  await b.settle(); core.tick();
  expect(obs().map(o => o.progress)).toEqual(["pending","notified"]);
  expect(core.gate.approve(1)).toBe(true);
  await b.settle(); core.tick();
  expect(b.world.effects()).toHaveLength(2);
  expect(db.get("select state from matters")!.state).toBe("closed");
});

test("R06 主人采纳新范围或暂停后，不准启动旧版派活卡", async () => {
  const { db, core, sourceId } = await start();
  const t = core.loop.current!;
  await change({ sourceId, operation: "track", goal: "发布开发环境" });
  core.requester.bindTurn(t);
  const matterId = db.get("select canonical_id from matter_refs")!.canonical_id;
  db.insert("grants", { action: "job_code", kind: "once", state: "card", cause: JSON.stringify({ from: "other", turn: t.id,
    mails: [t.mails[0].id] }), args: JSON.stringify({ task: "发布开发环境", then: "deploy" }),
    created_at: b.clock.now(), updated_at: b.clock.now() });
  await b.turn("owner", "改成只检查版本，别发了");
  await change({ operation: "adopt", matterId, goal: "只查版本" });
  expect(core.gate.approve(1)).toBe(false);
  expect(b.world.effects()).toHaveLength(0);
});

test("R03 已核实通知只撤对应草稿，不误撤同人另一项通知", async () => {
  const { db, core, accept, sourceId } = await start("请部署 DEV。请部署 STAGING");
  for (const [segmentId,environment] of [["1","DEV"],["2","STAGING"]])
    await change({ sourceId, segmentId, environment, goal: "部署 "+environment, operation:"track" });
  const obs = () => db.all("select id,progress from matter_obligations order by rowid");
  for (const [i, ob] of obs().entries()) {
    const text = i ? "STAGING" : "DEV";
    await accept(17+i,"部署 " + text);
    await use("draft_reply",{ obligationId: ob.id, text: "请确认", reply_text: "已部署 "+text });
  }
  const matterId = db.get("select canonical_id from matter_refs")!.canonical_id;
  const t = await b.turn("feed","DEV 已部署，请验收");
  const [notice] = recordFacts(db,[fact("done",t.mails[0].body,{ actorKey:"local",recipientKey:"fake:张三",
    direction:"outgoing",origin:"owner",occurredAt:b.clock.now()+1000 })],{ inboxIds:[t.mails[0].id] });
  await change({ matterId, sourceId: notice, operation:"notify", obligationId:obs()[0].id });
  expect(core.gate.approve(1)).toBe(false);
  expect(core.gate.approve(2)).toBe(true);
  await b.settle(); core.tick();
  expect(b.world.effects()).toHaveLength(1);
  expect(db.get("select state from matters")!.state).toBe("closed");
});

test("R03 主人的旧版本通知、未完成的口头承诺均不能抵销部署交付", async () => {
  const { db, accept, owner } = await start();
  await accept();
  await owner("DEV 已部署，版本是 " + "b".repeat(40));
  expect(db.get("select progress from matter_obligations")!.progress).toBe("delivered");
  expect(db.get("select state from matters")!.state).toBe("open");
});

for (const invalid of [false,true]) test("R53 一份草稿包含两项交付，批准逐项复核、对账只发送一次，变更=" + invalid, async () => {
  const { db, core, accept, sourceId } = await start("部署 DEV。部署 STAGING");
  for (const [segmentId,environment] of [["1","DEV"],["2","STAGING"]])
    await change({ sourceId, segmentId, environment, goal: "部署 "+environment, operation:"track" });
  await accept(17,"部署 DEV");
  await accept(18,"部署 STAGING");
  const ids = db.all("select id from matter_obligations order by rowid").map(o => o.id);
  await use("draft_reply",{ obligationIds: ids, text: "等确认", reply_text: "DEV 和 STAGING 已部署" });
  const plan = db.get("select plan from matter_sends")?.plan;
  expect(plan && JSON.parse(plan).bindings.map((r: {obligationId:string}) => r.obligationId).sort()).toEqual(ids.sort());
  b.end();
  if (invalid) db.run("update deliveries set phase='blocked' where job_id=17");
  expect(core.gate.approve(1)).toBe(!invalid);
  await b.settle(); core.tick(); core.tick();
  expect(b.world.effects()).toHaveLength(invalid ? 0 : 1);
  const progress = invalid ? "delivered" : "notified";
  expect(db.all("select progress from matter_obligations")).toEqual([{ progress }, { progress }]);
  expect(db.get("select state from matters")!.state).toBe(invalid ? "open" : "closed");
});

test("R02 回信只是收到和稍后交付，已发回执不抵销承诺", async () => {
  const { db, core } = await start("周五能给我图吗");
  await use("draft_reply",{ text: "收到需求", reply_text: "收到，晚点把样片发你。" });
  expect(core.gate.approve(1)).toBe(true);
  await b.settle(); core.tick();
  expect(db.get("select progress from matter_obligations")!.progress).toBe("responded");
  expect(db.get("select state from matters")!.state).toBe("open");
});

test("R03 同提交号本身不是通知，不能结单", async () => {
  const { db, accept, owner } = await start();
  await accept();
  await owner("a".repeat(40));
  expect(db.get("select progress from matter_obligations")!.progress).toBe("delivered");
});

test("R53 主人直接委托的调研也有来源、实际结果和版本，但不能向外发", async () => {
  b = await bench();
  const { core } = b, db = core.store;
  const turn = await b.turn("owner", "查样片导出格式");
  core.requester.bindTurn(turn);
  const job = core.jobs.reserve("research","格式",{ byOwner:true,turn:turn.id });
  db.run("update jobs set state='done',result='已确认导出格式',ended_at=? where id=?", b.clock.now(), job);
  core.requester.accept(job);
  core.requester.accept(job);
  expect(db.all("select * from source_events where kind='delivery'")).toHaveLength(1);
  expect(db.get("select progress from matter_obligations")?.progress).toBe("delivered");
  expect(core.gate.open()).toHaveLength(0);
});

test("R07 原消息撤回后仍未开工的旧审批要立即失效", async () => {
  const { db, core } = await start();
  const t = core.loop.current!;
  core.requester.bindTurn(t);
  db.insert("grants", { action: "job_code", kind: "once", state: "card", cause: JSON.stringify({ from: "other", turn: t.id,
    mails: [t.mails[0].id] }), args: JSON.stringify({ task: "部署 DEV", then: "deploy" }),
    created_at: b.clock.now(), updated_at: b.clock.now() });
  core.chain.receive(fact("req","",{ revision:"2", unavailable:"deleted" }));
  expect(core.gate.approve(1)).toBe(false);
  expect(db.get("select operation from matter_intents order by id desc")?.operation).toBe("suggest");
});

test("R15 pending 改成 counting 也不能在缺少主人批准的情况下发出", async () => {
  const { db, core, accept } = await start();
  await accept();
  await draft();
  b.end();
  db.run("update grants set state='counting',asked='yes',due_at=? where id=1", b.clock.now());
  core.tick(); await b.settle();
  expect(b.world.effects()).toHaveLength(0);
});

for (const [text, shift, allowed] of [
  ["DEV 已部署，我已收到结果", -1, false], ["已收到截图", 10, false], ["DEV 已收到截图", 10, false],
  ["TEST 已部署，我已确认", 10, false], ["DEV 已确认，正式还没好", 10, false],
  ["DEV 已确认失败", 10, false], ["DEV bbbbbbb 部署结果已收到", 10, false],
  ["DEV 已部署，我已收到结果", 10, true], ["不用回复了", 10, true],
] as const) test("R34 申请人免回核对交付版本、时序和对象 " + shift + text, async () => {
  const { db, accept, core } = await start();
  await accept();
  await draft();
  const before = core.gate.open().map(r=>r.id);
  expect(before.length).toBeGreaterThan(0);
  const at = b.clock.now();
  b.clock.set(at + 50);
  const t = await b.turn("other", text);
  const [sourceId] = recordFacts(db,[fact("receipt",text,{occurredAt:at+shift})],{inboxIds:[t.mails[0].id]});
  const response = await change({ operation:"waive", sourceId, matterId:db.get("select canonical_id from matter_refs")!.canonical_id });
  if (!allowed) expect(response).toContain("没做");
  expect(db.get("select progress from matter_obligations")!.progress).toBe(allowed ? "waived" : "delivered");
  expect(core.gate.open().map(r=>r.id)).toEqual(allowed ? [] : before);
});
