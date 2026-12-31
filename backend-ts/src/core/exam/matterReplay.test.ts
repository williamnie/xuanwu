import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshot } from "../backup/snapshot.ts";
import { Store } from "../db.ts";
import { MATTER_VERSION, type SourceOffset } from "../matters/contracts.ts";
import { linkMatter, recordFacts } from "../matters/store.ts";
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
afterEach(() => {
  if (home) { db.close(); rmSync(home, { recursive: true, force: true }); home = ""; }
});

test("孟浩 v1 固定时钟、假远端和假 CI，可单独截到拟稿失败，不泄漏后来的答复", () => {
  expect(MATTER_VERSION).toBe(1);
  expect(sample.version).toBe("meng-hao/v1");
  expect(mengHao()).toEqual(sample);
  expect(sample.facts.map(f => f.nativeId)).toEqual(["e1", "e1", "e2", "g1", "ci1", "draft1", "e3", "e4"]);
  expect(request).toMatchObject({ chatKey: "C1", actorKey: "P1", origin: "other", text: expect.stringContaining(sample.a) });
  expect(duplicate).toEqual(request);
  expect(response).toMatchObject({ chatKey: "C2", origin: "owner", recipientKey: "P1", text: "收到，晚点给你" });
  expect(approval).toMatchObject({ kind: "approval", grantRef: "gate:g1", purpose: "deploy" });
  expect(sample.m).toMatch(/^[0-9a-f]{40}$/);
  expect(sample.m).not.toBe(sample.a);
  expect(deployed).toMatchObject({ kind: "delivery", environment: "DEV", commit: sample.m, servedVersion: sample.m,
    state: "succeeded", attemptRef: "fixture:attempt:1", rev: 1 });
  expect(failed).toMatchObject({ kind: "draft", state: "failed" });
  expect(notified).toMatchObject({ origin: "owner", recipientKey: "P1", text: expect.stringContaining(sample.m) });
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
    join source_events s on s.id=e.source_id where e.matter_id='M1' order by seq`);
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
    if (!pass) {
      snapshot({ dir, home }, notified.receivedAt);
      db.close();
      const restored = Bun.spawnSync([process.execPath, "--no-env-file", "run", join(import.meta.dir, "../backup/restore.ts"), "--dir", dir],
        { env: { HOME: home, PATH: process.env.PATH } });
      expect(restored.exitCode).toBe(0);
      db = new Store(join(dir, "xuanwu.db"));
    }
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
  db.run("update matters set rev=2,goal='B' where id='M1'");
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
