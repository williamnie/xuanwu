import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshot } from "../backup/snapshot.ts";
import { Store } from "../db.ts";
import { MATTER_VERSION, type Fact, type SourceOffset } from "../matters/contracts.ts";
import { linkMatter, matterKey, readSourceOffset, recordFacts } from "../matters/store.ts";
import { chatBench } from "../packages/chatBench.ts";
import { openShop, TASK } from "../packages/delivery/shopFixture.ts";
import { mengHao, mengHaoAt } from "./mengHao.ts";

const sample = mengHao(), matter = { id: "M1", goal: "把 A 上到 DEV" };
const [request, duplicate, response, approval, deployed, failed, notified, thanks] = sample.facts;
let home: string, db: Store;
function start() {
  home = mkdtempSync(join(tmpdir(), "matter-replay-"));
  const dir = join(home, "core");
  db = new Store(join(dir, "xuanwu.db"));
  return dir;
}
function restore(dir: string) {
  snapshot({ dir, home }, notified.receivedAt);
  db.close();
  const restored = Bun.spawnSync([process.execPath, "--no-env-file", "run", join(import.meta.dir, "../backup/restore.ts"), "--dir", dir],
    { env: { HOME: home, PATH: process.env.PATH } });
  expect(restored.exitCode).toBe(0);
  db = new Store(join(dir, "xuanwu.db"));
}
afterEach(() => {
  if (home) { db.close(); rmSync(home, { recursive: true, force: true }); home = ""; }
});

test("孟浩 v1 固定时钟、假远端和假 CI，可单独截到拟稿失败，不泄漏后来的答复", () => {
  expect(MATTER_VERSION).toBe(1);
  expect(sample.version).toBe("meng-hao/v1");
  expect(mengHao()).toEqual(sample);
  expect(sample.facts.map(f => f.nativeId)).toEqual(["e1", "e1", "e2", "g1", "ci1", "draft1", "e3", "e4"]);
  expect(request).toMatchObject({ chatKey: "C1", actorKey: "P1", origin: "other", text: `麻烦把 A 分支的 ${sample.a} 发到 DEV` });
  expect(duplicate).toEqual(request);
  expect(response).toMatchObject({ chatKey: "C2", origin: "owner", recipientKey: "P1", text: "收到，晚点给你" });
  expect(approval).toMatchObject({ kind: "approval", grantRef: "gate:g1", purpose: "deploy" });
  expect(sample.m).toMatch(/^[0-9a-f]{40}$/);
  expect(sample.m).not.toBe(sample.a);
  expect(deployed).toMatchObject({ kind: "delivery", environment: "DEV", commit: sample.m, servedVersion: sample.m,
    state: "succeeded", attemptRef: "fixture:attempt:1", rev: 1 });
  expect(failed).toMatchObject({ kind: "draft", state: "failed" });
  expect(notified).toMatchObject({ origin: "owner", recipientKey: "P1", text: `A 已部署到 DEV，版本是 ${sample.m}` });
  expect(thanks).toMatchObject({ origin: "other", actorKey: "P1" });
  expect(sample.facts.map(f => f.occurredAt)).toEqual(
    ["11:36:17", "11:36:17", "11:37:00", "11:39:00", "11:58:00", "11:58:36", "13:51:00", "13:51:01"]
      .map(time => Date.parse(`2027-03-08T${time}+08:00`)));
  expect(sample.chat.messages.map(m => m.nativeId)).toEqual(["e1", "e1", "e2", "e3", "e4"]);
});

test("三路在拟稿失败时拿同一版材料，聊天游标、事项序号和回信依据都看不到未来", () => {
  const before = mengHaoAt(sample, failed.receivedAt);
  expect(before.chat.messages.map(m => m.nativeId)).toEqual(["e1", "e1", "e2"]);
  expect(before.chat.next.cursor).toBe("e2");
  expect(before.snapshot.lastSeq).toBe(5);
  expect(before.snapshot.events.map(e => e.seq)).toEqual([1, 2, 3, 4, 5]);
  expect(before.conversation.original).toEqual({ source: "fake-dws", accountKey: "owner-1", chatKey: "C1", recipientKey: "P1" });
  expect(before.conversation.facts.map(f => f.nativeId)).toEqual(["e1", "e2", "g1", "ci1", "draft1"]);
  expect(JSON.stringify(before)).not.toContain("A 已部署到 DEV");
  const after = mengHaoAt(sample, thanks.receivedAt);
  expect(after.snapshot.lastSeq).toBe(7);
  expect(after.snapshot.rev).toBe(1);
  expect(after.conversation.watermarks).not.toEqual(before.conversation.watermarks);
  expect(after.chat).toEqual(sample.chat);
});

test("R14 重启、恢复后重复投递，序号、关联、未决和已处理状态都不变，正文不进主库", () => {
  const dir = start();
  const replay = () => {
    recordFacts(db, sample.facts, { matter });
    linkMatter(db, matter.id, { type: "attempt", entityId: "fixture:attempt:1", role: "owner", fromRev: 1 });
  };
  const rows = () => db.all(`select e.seq,s.native_id,e.status from matter_events e
    join source_events s on s.id=e.source_id where e.matter_id=? order by seq`, matterKey(matter.id));
  recordFacts(db, sample.facts.slice(0, 6), { matter });
  expect(rows().map(r => r.native_id)).toEqual(["e1", "e2", "g1", "ci1", "draft1"]);
  db.close();
  db = new Store(join(dir, "xuanwu.db"));
  replay();
  const expected = ["e1", "e2", "g1", "ci1", "draft1", "e3", "e4"].map((id, i) =>
    ({ seq: i + 1, native_id: id, status: "pending" }));
  for (let pass = 0; pass < 2; pass++) {
    replay();
    expect(rows()).toEqual(expected);
    expect(db.all("select rev,last_seq,decided_seq from matters")).toEqual([{ rev: 1, last_seq: 7, decided_seq: 0 }]);
    expect(db.all("select entity_id from matter_links")).toEqual([{ entity_id: "fixture:attempt:1" }]);
    const sources = db.all("select * from source_events");
    expect(sources).toHaveLength(7);
    expect(JSON.stringify(sources)).not.toContain("收到，晚点给你");
    expect(db.all("select * from grants")).toEqual([]);
    if (!pass) restore(dir);
  }
  db.run("update matter_events set status='processed' where seq=2");
  replay();
  expect(rows().filter(row => row.status === "pending").map(r => r.seq)).toEqual([1, 3, 4, 5, 6, 7]);
  recordFacts(db, [request], { matter: { ...matter, id: "M2" } });
  expect(() => linkMatter(db, "M2", { type: "attempt", entityId: "fixture:attempt:1", role: "owner", fromRev: 1 })).toThrow();
  expect(db.all("select * from matter_links")).toHaveLength(1);
});

test("来源键分账号和修订，合批信多对多，迟到的旧尝试只追加，重放不改目标", () => {
  start();
  const put = (key: string) => db.insert("inbox", { who: "other", name: "P1", channel: "假聊天",
    said_at: 1, received_at: 1, body: "合批", key });
  const first = put("one"), second = put("two");
  recordFacts(db, [request, response], { inboxIds: [first] });
  expect(db.all("select * from source_events where analysis='pending'")).toHaveLength(2);
  recordFacts(db, [duplicate], { inboxIds: [first, second] });
  expect(db.all("select * from source_inbox")).toHaveLength(3);
  recordFacts(db, [request, response, { ...request, accountKey: "other" }, { ...request, revision: "2" }], { matter });
  db.run("update matters set rev=2,goal='B' where id=?", matterKey(matter.id));
  recordFacts(db, [deployed, duplicate], { matter });
  expect(db.all("select * from source_events")).toHaveLength(5);
  expect(db.all("select * from source_events where analysis='pending'")).toHaveLength(0);
  expect(db.all("select rev,goal,last_seq,decided_seq,state from matters"))
    .toEqual([{ rev: 2, goal: "B", last_seq: 5, decided_seq: 0, state: "open" }]);
});

test("坏来源回滚整批，缺页和游标一起保存，重送旧页不能倒退", () => {
  start();
  const next: SourceOffset = { source: request.source, accountKey: request.accountKey, objectKey: "chat",
    cursor: "p1", coveredThrough: request.occurredAt, gap: "缺一页" };
  const offset = { previous: null, next };
  expect(() => recordFacts(db, [request, { ...response, nativeId: " " }], { matter, offset })).toThrow();
  for (const table of ["matters", "source_events", "source_offsets", "matter_events"]) expect(db.all(`select * from ${table}`)).toEqual([]);
  recordFacts(db, [request], { matter, offset });
  recordFacts(db, [duplicate], { matter, offset });
  expect(() => recordFacts(db, [{ ...duplicate, actorKey: "P2" }], { matter, offset })).toThrow();
  expect(db.all("select cursor,gap from source_offsets")).toEqual([{ cursor: "p1", gap: "缺一页" }]);
  const later = { ...next, cursor: "p2", coveredThrough: response.occurredAt, gap: null };
  recordFacts(db, [response], { matter, offset: { previous: next, next: later } });
  expect(() => recordFacts(db, [duplicate], { matter, offset })).toThrow();
  expect(() => recordFacts(db, [{ ...request, accountKey: "other" }], { matter,
    offset: { previous: later, next: { ...later, cursor: "p3" } } })).toThrow();
  expect(db.all("select cursor,gap from source_offsets")).toEqual([{ cursor: "p2", gap: null }]);
  expect(db.all("select * from source_events")).toHaveLength(2);
});

test("不开影子写入，假钉钉照常收信，老批准能派一次活，不能自动发布或代发", async () => {
  const chat = await chatBench();
  try {
    const message = sample.chat.messages[0];
    chat.direct({ id: "e1", text: message.text, from: message.actorKey, name: "孟浩", chat: message.chatKey });
    const [mail] = await chat.letters(1);
    expect(mail.body).toContain(sample.a);
    expect(chat.core.store.all("select * from source_events")).toEqual([]);
    expect(chat.sent()).toEqual([]);
  } finally { await chat.close(); }
  const x = await openShop({ legacy: true, ai({ repo, ran }) {
    repo.edit();
    ran();
    return "提交：" + repo.commit("写明单位", "export.txt");
  } });
  try {
    await x.ask(TASK + "；推上去", { then: "push" });
    expect((await x.accept()).phase).toBe("ready");
    expect(x.asks).toHaveLength(1);
    expect(x.remote()).toBe(x.first);
    expect(x.orders).toEqual([]);
    expect(x.b.world.effects()).toEqual([]);
    expect(x.b.core.store.all("select * from matters")).toEqual([]);
  } finally { await x.close(); }
}, 25000);

for (const conflict of ["坏事件", "游标冲突"]) test(`R14 外层捕获${conflict}并提交，只回滚失败的批次`, () => {
  start();
  const next: SourceOffset = { source: request.source, accountKey: request.accountKey, objectKey: "chat",
    cursor: "p1", coveredThrough: request.occurredAt, gap: null };
  db.tx(() => {
    recordFacts(db, [request], { offset: { previous: null, next } });
    const mail = db.insert("inbox", { who: "other", name: "P1", channel: "假聊天", said_at: 1, received_at: 1, body: "合批" });
    const facts = [request, response];
    if (conflict === "坏事件") facts.push({ ...response, nativeId: " " });
    expect(() => recordFacts(db, facts, {
      matter, inboxIds: [mail], offset: { previous: conflict === "坏事件" ? next : null, next: { ...next, cursor: "p2" } },
    })).toThrow();
    recordFacts(db, [approval]);
  });
  expect(db.all("select native_id,analysis from source_events order by id")).toEqual([
    { native_id: "e1", analysis: "pending" }, { native_id: "g1", analysis: "pending" },
  ]);
  expect(db.all("select cursor from source_offsets")).toEqual([{ cursor: "p1" }]);
  expect(db.all("select * from inbox")).toHaveLength(1);
  for (const table of ["source_inbox", "matters", "matter_events"]) expect(db.all(`select * from ${table}`)).toEqual([]);
});

test("同键换原件不能把新引用挂在旧来源上，拒绝后原件仍能归属", () => {
  start();
  const ids = recordFacts(db, [request]);
  expect(() => recordFacts(db, [{ ...request, ref: "fake-dws:other" }], { matter })).toThrow();
  expect(db.all("select ref,analysis from source_events")).toEqual([{ ref: request.ref, analysis: "pending" }]);
  expect(db.all("select * from matter_events")).toEqual([]);
  expect(recordFacts(db, [duplicate], { matter })).toEqual(ids);
  expect(db.all("select source_id,basis_ref from matter_events")).toEqual([{ source_id: ids[0], basis_ref: request.ref }]);
});

for (const multiple of [false, true]) test(`R14 来源编号和修订脱敏${multiple ? "后重名" : ""}，恢复重放仍命中各自的原件`, () => {
  const dir = start();
  const a = "sk-pretend-only-9237184334567", b = "sk-pretend-only-9237184334568";
  const facts = [{ ...request, nativeId: a, revision: a }];
  if (multiple) facts.push({ ...request, nativeId: b, revision: a }, { ...request, nativeId: a, revision: b });
  const ids = recordFacts(db, facts, { matter });
  expect(new Set(ids).size).toBe(facts.length);
  db.run("update matter_events set status='processed' where seq=1");
  const pending = () => db.all("select seq,source_id,status from matter_events order by seq");
  const before = pending();
  restore(dir);
  const rows = db.all("select native_id,revision from source_events");
  expect(rows).toEqual(facts.map(() => ({ native_id: "[已隐藏]", revision: "[已隐藏]" })));
  expect(recordFacts(db, facts, { matter })).toEqual(ids);
  expect(db.all("select id from source_events")).toHaveLength(facts.length);
  expect(pending()).toEqual(before);
  expect(db.get("select last_seq from matters")?.last_seq).toBe(facts.length);
});

test("引用也含脱敏编号时，恢复后按原引用核对，归属仍使用库内同一份脱敏引用", () => {
  const dir = start();
  const fact = { ...request, nativeId: "sk-pretend-only-9237184334567", ref: "fake-dws:sk-pretend-only-9237184334567" };
  const ids = recordFacts(db, [fact]);
  restore(dir);
  expect(() => recordFacts(db, [{ ...fact, ref: "fake-dws:sk-pretend-only-9237184334568" }], { matter })).toThrow();
  expect(recordFacts(db, [fact], { matter })).toEqual(ids);
  expect(db.all("select s.ref,e.basis_ref from matter_events e join source_events s on s.id=e.source_id"))
    .toEqual([{ ref: "fake-dws:[已隐藏]", basis_ref: "fake-dws:[已隐藏]" }]);
});

const maskedA = "sk-pretend-only-9237184334567", maskedB = "sk-pretend-only-9237184334568";
const page: SourceOffset = { source: request.source, accountKey: request.accountKey, objectKey: "chat",
  cursor: maskedA, coveredThrough: request.occurredAt, gap: null };
const attempt = { type: "attempt", entityId: "fixture:" + maskedA, role: "owner", fromRev: 1 };

test("R14 游标脱敏后可重放、续页，换成另一个脱敏后同名的游标仍拒绝", () => {
  const dir = start();
  const first = [{ ...request, nativeId: maskedA }];
  const options = { matter, offset: { previous: null, next: page } };
  const ids = recordFacts(db, first, options);
  restore(dir);
  expect(db.all("select cursor from source_offsets")).toEqual([{ cursor: "[已隐藏]" }]);
  expect(recordFacts(db, first, options)).toEqual(ids);
  const next = { ...page, cursor: "e2", coveredThrough: response.occurredAt };
  for (const cursor of [maskedB, "[已隐藏]", null]) {
    expect(() => recordFacts(db, [response], { matter, offset: { previous: { ...page, cursor }, next } })).toThrow();
  }
  expect(db.all("select last_seq from matters")).toEqual([{ last_seq: 1 }]);
  recordFacts(db, [response], { matter, offset: { previous: page, next } });
  expect(db.all("select cursor from source_offsets")).toEqual([{ cursor: "e2" }]);
  expect(db.all("select last_seq from matters")).toEqual([{ last_seq: 2 }]);
  expect(() => recordFacts(db, first, options)).toThrow();
});

for (const multiple of [false, true]) test(`R14 尝试编号脱敏${multiple ? "后重名" : ""}，关联不重复也不能转给另一件事`, () => {
  const dir = start();
  recordFacts(db, [request], { matter });
  recordFacts(db, [response], { matter: { ...matter, id: "M2" } });
  const links = multiple ? [attempt, { ...attempt, entityId: "fixture:" + maskedB }] : [attempt];
  for (const link of links) linkMatter(db, "M1", link);
  restore(dir);
  expect(db.all("select entity_id from matter_links")).toEqual(links.map(() => ({ entity_id: "fixture:[已隐藏]" })));
  for (const link of links) linkMatter(db, "M1", link);
  expect(db.all("select * from matter_links")).toHaveLength(links.length);
  for (const link of links) expect(() => linkMatter(db, "M2", link)).toThrow();
  const shared = { ...attempt, type: "chat", role: "context" };
  for (const id of ["M1", "M2"]) linkMatter(db, id, shared);
  expect(db.all("select * from matter_links")).toHaveLength(links.length + 2);
});

test("v2 已有的游标和关联在升级、备份、恢复后仍可续用，保留行号与结束版本", () => {
  const dir = start();
  recordFacts(db, [request], { matter });
  // 只替换本次空白临时库里的两张表，复原 v2 的明文约束。
  db.sqlite.run(`drop table source_offsets;
    create table source_offsets(source text, account_key text, object_key text, cursor text, covered_through integer, gap text,
      primary key(source,account_key,object_key));
    drop table matter_links;
    create table matter_links(matter_id text, entity_type text, entity_id text, role text, from_rev integer, to_rev integer,
      primary key(matter_id,entity_type,entity_id,role,from_rev));
    create unique index matter_attempt_owner on matter_links(entity_id) where entity_type='attempt' and role='owner';
    update matter_schema set version=2;`);
  db.run("insert into source_offsets(rowid,source,account_key,object_key,cursor,covered_through) values(42,?,?,?,?,?)",
    page.source, page.accountKey, page.objectKey, page.cursor, page.coveredThrough);
  db.run("insert into matter_links(rowid,matter_id,entity_type,entity_id,role,from_rev,to_rev) values(37,'M1','attempt',?,'owner',1,2)",
    attempt.entityId);
  db.close();
  db = new Store(join(dir, "xuanwu.db"));
  expect(db.get("select rowid from source_offsets")?.rowid).toBe(42);
  expect(db.get("select rowid from matter_links")?.rowid).toBe(37);
  restore(dir);
  linkMatter(db, "M1", attempt);
  expect(db.all("select to_rev from matter_links")).toEqual([{ to_rev: 2 }]);
  recordFacts(db, [response], { matter, offset: { previous: page, next: { ...page, cursor: "e2" } } });
  expect(db.all("select cursor from source_offsets")).toEqual([{ cursor: "e2" }]);
  expect(db.all("pragma foreign_key_check")).toEqual([]);
});

test("R14 两条来源的对象和缺页说明脱敏后重名，也各自核对原进度", () => {
  const dir = start();
  const streams = [maskedA, maskedB].map(objectKey => ({ ...page, objectKey, gap: "缺页 " + objectKey, cursor: null }));
  for (const next of streams) recordFacts(db, [], { offset: { previous: null, next } });
  restore(dir);
  for (const next of streams) recordFacts(db, [], { offset: { previous: null, next } });
  expect(() => recordFacts(db, [], { offset: { previous: streams[0], next: { ...streams[1], cursor: "p2" } } })).toThrow();
  recordFacts(db, [], { offset: { previous: streams[1], next: { ...streams[1], cursor: "p2", gap: null } } });
  expect(db.all("select cursor from source_offsets order by cursor")).toEqual([{ cursor: null }, { cursor: "p2" }]);
});

test("R14 未归属交付的首次范围跨重启有效，换版重投回滚整批", () => {
  const dir = start();
  if (deployed.kind !== "delivery") throw new Error("缺交付样例");
  const ids = recordFacts(db, [deployed]);
  restore(dir);
  db.tx(() => {
    expect(() => recordFacts(db, [request, { ...deployed, rev: 2 }], { matter })).toThrow();
  });
  expect(db.all("select analysis from source_events")).toEqual([{ analysis: "pending" }]);
  expect(db.all("select * from matters")).toEqual([]);
  expect(recordFacts(db, [deployed], { matter })).toEqual(ids);
  expect(db.all("select scope_rev from matter_events")).toEqual([{ scope_rev: 1 }]);
  expect(() => recordFacts(db, [{ ...deployed, rev: 2 }])).toThrow();
});

for (const field of ["source", "accountKey", "objectKey"]) test(`R14 即使 next 一致，previous 换 ${field} 仍须整批回滚`, () => {
  start();
  const next = { ...page, cursor: "p1" };
  recordFacts(db, [request], { offset: { previous: null, next } });
  const mail = db.insert("inbox", { who: "other", name: "P1", channel: "demo", said_at: 1, received_at: 1, body: "合批" });
  expect(() => recordFacts(db, [request, response], {
    matter, inboxIds: [mail], offset: { previous: { ...next, [field]: "other" }, next },
  })).toThrow();
  expect(db.all("select analysis from source_events")).toEqual([{ analysis: "pending" }]);
  for (const name of ["source_inbox", "matter_events", "matters"]) expect(db.all(`select * from ${name}`)).toEqual([]);
});

for (const ids of [[maskedA], [maskedA, maskedB]]) test(`R14 ${ids.length} 个会被脱敏的事项编号恢复后仍可区分、回放和关联`, () => {
  const dir = start();
  const replay = () => ids.forEach((id, i) => {
    recordFacts(db, [request], { matter: { id, goal: "DEV" + i } });
    linkMatter(db, id, { ...attempt, entityId: "fixture:" + i });
  });
  replay();
  restore(dir);
  replay();
  expect(db.all("select goal,last_seq from matters order by goal")).toEqual(ids.map((_, i) => ({ goal: "DEV" + i, last_seq: 1 })));
  expect(db.all("select * from matter_events")).toHaveLength(ids.length);
  expect(db.all("select * from matter_links")).toHaveLength(ids.length);
  expect(db.all("pragma foreign_key_check")).toEqual([]);
});

test("R14 冷启动只拿恢复库与来源标识，重扫旧页、补齐漏项、断点继续，不使用脱敏占位符", () => {
  const dir = start();
  const stream = { source: request.source, accountKey: request.accountKey, objectKey: "chat" };
  recordFacts(db, [request, notified], { matter, offset: { previous: null, next: { ...stream,
    coveredThrough: notified.receivedAt, gap: null, cursor: maskedB } } });
  db.run("update matter_events set status='processed' where seq=1");
  restore(dir);
  expect(readSourceOffset(db, stream)).toBeNull();
  const deliver = (facts: typeof sample.facts, cursor: string) => recordFacts(db, facts, { matter, offset: {
    previous: readSourceOffset(db, stream),
    next: { ...stream, cursor, coveredThrough: facts.at(-1)!.receivedAt, gap: null },
  } });
  expect(() => deliver([response], "[已隐藏]")).toThrow();
  deliver([request, response], "rescan-1");
  db.close();
  db = new Store(join(dir, "xuanwu.db"));
  expect(readSourceOffset(db, stream)?.cursor).toBe("rescan-1");
  deliver([response, notified, thanks], "rescan-2");
  expect(readSourceOffset(db, stream)?.cursor).toBe("rescan-2");
  expect(db.all("select native_id,status from source_events join matter_events on source_id=id order by native_id"))
    .toEqual(["e1", "e2", "e3", "e4"].map((native_id, i) => ({ native_id, status: i ? "pending" : "processed" })));
});

for (const version of [1, 2]) test(`R14 v${version} 先脱敏后迁移，无法核实的旧尝试不能被其他事项认领`, () => {
  const dir = start();
  for (const id of ["M1", "M2"]) db.insert("matters", { id, goal: "DEV", updated_at: 1 });
  db.sqlite.run(`drop table matter_links;
    create table matter_links(matter_id text,entity_type text,entity_id text,role text,from_rev integer,to_rev integer,
      primary key(matter_id,entity_type,entity_id,role,from_rev));
    drop table source_offsets;`);
  db.run("insert into matter_links values('M1','attempt',?,'owner',1,null)", attempt.entityId);
  if (version === 1) {
    db.sqlite.run(`drop table source_events;
      create table source_events(id integer primary key,source text,account_key text,kind text,native_id text,revision text,
        actor_key text,chat_key text,origin text,direction text,recipient_key text,occurred_at integer,received_at integer,
        ref text,unavailable text,analysis text,unique(source,account_key,kind,native_id,revision));`);
    db.run("insert into source_events values(7,?,?,'chat',?,'1','P1','C1','other','incoming','owner-1',1,2,?,null,'pending')",
      request.source, request.accountKey, maskedA, request.ref);
  }
  db.run("update matter_schema set version=?", version);
  restore(dir);
  for (let i = 0; i < 2; i++) {
    expect(() => linkMatter(db, "M2", attempt)).toThrow();
    expect(() => linkMatter(db, "M2", { ...attempt, entityId: "fixture:[已隐藏]" })).toThrow();
    expect(db.all("select * from matter_links")).toHaveLength(1);
    if (version === 1) {
      for (const nativeId of [maskedA, "[已隐藏]"]) expect(() => recordFacts(db, [{ ...request, nativeId }], { matter })).toThrow();
      expect(db.all("select id from source_events")).toEqual([{ id: 7 }]);
    }
    db.close();
    db = new Store(join(dir, "xuanwu.db"));
  }
});

test("恢复后只用库内规范事项编号重放、追加和关联，旧编号仍指向同一件事", () => {
  const dir = start();
  for (const [i, id] of [maskedA, maskedB].entries()) {
    recordFacts(db, [request], { matter: { id, goal: "DEV" + i } });
    linkMatter(db, id, { ...attempt, entityId: "fixture:" + i });
  }
  restore(dir);
  // 冷启动只读恢复库，不调用 matterKey(原编号)，也不把原编号带入重放。
  const refs = () => db.all<{ id: string; goal: string }>("select canonical_id as id,goal from matter_refs order by goal");
  const cold = refs();
  expect(new Set(cold.map(row => row.id)).size).toBe(2);
  for (const [i, row] of cold.entries()) {
    expect(row.id).toMatch(/^matter:v1:[0-9a-f]{64}$/);
    linkMatter(db, row.id, { ...attempt, entityId: "fixture:" + i });
    recordFacts(db, [duplicate, response], { matter: row });
    linkMatter(db, row.id, { ...attempt, entityId: "extra:" + i });
  }
  db.close();
  db = new Store(join(dir, "xuanwu.db"));
  expect(refs()).toEqual(cold);
  for (const [i, id] of [maskedA, maskedB].entries()) {
    recordFacts(db, [response], { matter: { id, goal: "不应改目标" } });
    linkMatter(db, id, { ...attempt, entityId: "extra:" + i });
  }
  expect(db.all("select goal,last_seq from matters order by goal")).toEqual([
    { goal: "DEV0", last_seq: 2 }, { goal: "DEV1", last_seq: 2 },
  ]);
  expect(db.all("select * from matter_links")).toHaveLength(4);
  expect(db.all("select * from matter_events")).toHaveLength(4);
  expect(db.all("pragma foreign_key_check")).toEqual([]);
});

// 对应 582594ab 的 v3 先收 rev=1，重投成 rev=2 才归属，998f7e62 升级时又把 2 回填到了来源。
// 用这两版实际留下的状态做固定反例，跑考题无需 Git 历史。
for (const version of [3, 4]) test(`v${version} 历史关联上的版本即使一致也不确权，保留关联、重开待核实`, () => {
  const dir = start();
  if (deployed.kind !== "delivery") throw new Error("缺交付样例");
  const unknown = { ...deployed, nativeId: "ci2", ref: "ci:2" };
  recordFacts(db, [request, deployed], { matter });
  recordFacts(db, [unknown]);
  db.run("update matter_events set status='processed', scope_rev=case when seq=2 then 2 end");
  db.run("update matters set decided_seq=2");
  db.run("update source_events set scope_rev=case when native_id='ci1' then 2 end");
  if (version === 3) {
    db.sqlite.run(`alter table source_events drop column scope_rev;
      update matters set id='M1';
      update matter_events set matter_id='M1';`);
  }
  db.run("update matter_schema set version=?", version);
  for (let pass = 0; pass < 2; pass++) {
    db.close();
    db = new Store(join(dir, "xuanwu.db"));
    expect(db.all("select native_id,scope_rev from source_events where kind='delivery' order by id")).toEqual([
      { native_id: "ci1", scope_rev: null }, { native_id: "ci2", scope_rev: null },
    ]);
    expect(db.all("select seq,scope_rev,status from matter_events order by seq")).toEqual([
      { seq: 1, scope_rev: null, status: "processed" }, { seq: 2, scope_rev: null, status: "pending" },
    ]);
    expect(db.get("select legacy_scope_rev from matter_events where seq=2")).toEqual({ legacy_scope_rev: 2 });
    expect(db.get("select last_seq,decided_seq from matters")).toEqual({ last_seq: 2, decided_seq: 1 });
    for (const rev of [1, 2]) {
      expect(recordFacts(db, [{ ...deployed, rev }, { ...unknown, rev }], { matter })).toEqual([2, 3]);
    }
    expect(db.all("select * from source_events")).toHaveLength(3);
    expect(db.all("select scope_rev,analysis from source_events where kind='delivery' order by id")).toEqual([
      { scope_rev: null, analysis: "attached" }, { scope_rev: null, analysis: "pending" },
    ]);
    expect(db.all("select seq from matter_events order by seq")).toEqual([{ seq: 1 }, { seq: 2 }]);
    expect(db.all("pragma foreign_key_check")).toEqual([]);
  }
});

type ScopedFact = Extract<Fact, { rev: number }>;
function scopedSamples(): ScopedFact[] {
  if (deployed.kind !== "delivery" || failed.kind !== "draft") throw new Error("缺少交付或草稿样例");
  return [deployed, failed, { ...failed, kind: "receipt", state: "unknown", actionRef: "fixture:send:1" }];
}

for (const sample of scopedSamples()) test(`R14 v4 脱敏恢复：旧 ${sample.kind} 只去重，新证据随游标提交，重启可重扫和续读`, () => {
  const dir = start();
  const stream = { source: sample.source, accountKey: sample.accountKey, objectKey: sample.kind };
  const old = { ...sample, nativeId: maskedA, ref: "fixture:" + maskedA };
  const fresh = { ...sample, nativeId: "fresh", ref: "fixture:fresh", rev: 2 };
  const later = { ...fresh, nativeId: "later", ref: "fixture:later" };
  const next = { ...stream, cursor: "page-1", coveredThrough: 20, gap: null };
  const last = { ...next, cursor: "page-2", coveredThrough: 30 };
  // 还原 v4 落盘结构后走真实备份与恢复，升级前已经看不到原编号、引用和游标。
  db.sqlite.run(`drop view matter_refs;
    alter table source_events drop column legacy_scope_rev;
    alter table matter_events drop column legacy_scope_rev;
    update matter_schema set version=4`);
  recordFacts(db, [old], { matter, offset: { previous: null, next: { ...next, cursor: maskedB, coveredThrough: 40 } } });
  db.run("update matter_events set status='processed'");
  db.run("update matters set decided_seq=1");
  restore(dir);
  expect(db.get("select version from matter_schema")?.version).toBe(5);
  expect(db.get("select native_id,ref from source_events")).toEqual({ native_id: "[已隐藏]", ref: "fixture:[已隐藏]" });
  expect(readSourceOffset(db, stream)).toBeNull();
  const mail = db.insert("inbox", { who: "result", name: "fixture", channel: "demo", said_at: 1, received_at: 1, body: "重扫" });
  const target = { id: "M2", goal: "新的事项" };
  const batch = { matter: target, inboxIds: [mail], offset: { previous: null, next } };
  const reopen = () => { db.close(); db = new Store(join(dir, "xuanwu.db")); };
  const state = () => ["source_events", "source_inbox", "matter_events", "matters", "source_offsets"]
    .map(table => db.all(`select * from ${table} order by rowid`));
  const before = state();
  for (const conflict of [{ ...old, actorKey: "P2" }, { ...old, ref: "fixture:" + maskedB }]) {
    expect(() => recordFacts(db, [fresh, conflict], batch)).toThrow("身份或原件");
    expect(state()).toEqual(before);
  }
  reopen();
  const replay = () => recordFacts(db, [{ ...old, rev: 9 }, fresh, old], batch);
  expect(replay()).toEqual([1, 2, 1]);
  expect(readSourceOffset(db, stream)).toEqual(next);
  expect(db.all("select goal,last_seq,decided_seq from matters order by rowid")).toEqual([
    { goal: matter.goal, last_seq: 1, decided_seq: 0 }, { goal: target.goal, last_seq: 1, decided_seq: 0 },
  ]);
  expect(db.all("select source_id from source_inbox")).toEqual([{ source_id: 2 }]);
  const committed = state();
  reopen();
  expect(recordFacts(db, [old], { matter: { id: "M3", goal: "不应新建" }, inboxIds: [mail] })).toEqual([1]);
  expect(replay()).toEqual([1, 2, 1]);
  expect(replay()).toEqual([1, 2, 1]);
  expect(state()).toEqual(committed);
  const resume = () => ({ ...batch, offset: { previous: readSourceOffset(db, stream), next: last } });
  expect(() => recordFacts(db, [old, later, { ...fresh, rev: 3 }], resume())).toThrow("版本");
  expect(state()).toEqual(committed);
  reopen();
  expect(recordFacts(db, [old, fresh, later], resume())).toEqual([1, 2, 3]);
  reopen();
  expect(readSourceOffset(db, stream)).toEqual(last);
  expect(db.all("select source_id from source_inbox order by source_id")).toEqual([{ source_id: 2 }, { source_id: 3 }]);
  expect(db.all("select id,scope_rev,legacy_scope_rev from source_events order by id")).toEqual([
    { id: 1, scope_rev: null, legacy_scope_rev: 1 }, { id: 2, scope_rev: 2, legacy_scope_rev: null },
    { id: 3, scope_rev: 2, legacy_scope_rev: null },
  ]);
  expect(db.all(`select goal,seq,source_id,scope_rev,legacy_scope_rev,status from matter_events
    join matters on matters.id=matter_id order by source_id`)).toEqual([
    { goal: matter.goal, seq: 1, source_id: 1, scope_rev: null, legacy_scope_rev: 1, status: "pending" },
    { goal: target.goal, seq: 1, source_id: 2, scope_rev: 2, legacy_scope_rev: null, status: "pending" },
    { goal: target.goal, seq: 2, source_id: 3, scope_rev: 2, legacy_scope_rev: null, status: "pending" },
  ]);
  expect(db.all("pragma foreign_key_check")).toEqual([]);
});
