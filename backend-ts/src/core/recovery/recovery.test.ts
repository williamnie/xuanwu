import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bench, type Bench } from "../exam/bench.ts";
import { Store } from "../db.ts";
import { openShop, type Shop } from "../packages/delivery/shopFixture.ts";
import { businessHeld, businessPause } from "../stop.ts";
import { createDeliveryStore } from "../packages/delivery/store.ts";
import type { SourceBatch } from "../matters/contracts.ts";

let b: Bench | undefined, shop: Shop | undefined, dir = "";
afterEach(async () => {
  b?.dispose(); b = undefined;
  await shop?.close(); shop = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});
const hash = (home: string) => readdirSync(home, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
  .map(f => [f.name, createHash("sha256").update(readFileSync(join(f.parentPath, f.name))).digest("hex")]).sort();
const cli = (...args: string[]) => Bun.spawnSync([process.execPath, "--no-env-file", "run", join(import.meta.dir, "../main.ts"), "recover", ...args],
  { env: { PATH: process.env.PATH, TMPDIR: tmpdir(), HOME: tmpdir() }, timeout: 5000 });

function fixture() {
  dir = mkdtempSync(join(tmpdir(), "xw-readonly-"));
  const db = new Store(join(dir, "xuanwu.db"));
  try {
    for (const state of ["counting", "waiting", "agreed", "card", "void", "unclear", "started"]) {
      db.insert("grants", { kind: "once", state, action: "send_message", args: '{"text":"私密正文"}', created_at: 1, updated_at: 1, latest_at: 2 });
    }
    db.insert("jobs", { kind: "code", task: "不得输出", by_owner: 1, started_at: 1 });
    db.insert("journal", { kind: "mark", text: "business-hold:J1", status: "paused-command", at: 2 });
    db.insert("inbox", { who: "other", channel: "群", name: "保密姓名", body: "私密正文", received_at: 2, said_at: 2, state: "taken" });
    db.run("update matter_schema set version=5");
  } finally { db.close(); }
  mkdirSync(join(dir, "plugins/issues"), { recursive: true });
  const board = new Database(join(dir, "plugins/issues/issues.db"), { create: true });
  board.run("create table issues(id integer primary key,status text,job text,title text)");
  for (const [id, state] of [[49,"cancelled"],[50,"triage"],[51,"queued"],[52,"needs_user"]] as const)
    board.query("insert into issues values(?,?,?,?)").run(id, state, null, "保密标题");
  board.close();
  return dir;
}

test("R54/55 recover 冷启动只升级影子，倒数、未知、旧卡和原始私密内容均不外发", () => {
  const home = fixture(), before = hash(home);
  for (let i = 0; i < 2; i++) {
    const run = cli("--dir", home);
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString()).not.toMatch(/私密正文|保密姓名|不得输出|保密标题|paused-command/);
    const report = JSON.parse(run.stdout.toString());
    expect(report).toMatchObject({ mode: "read-only", schema: { before: 5, after: 6 }, pendingMail: 1,
      pausedJobs: [1], unknownActions: [6,7], expired: [1,2,3,4], board: { cancelled: [49], pending: [50,52], queued: [51] } });
    expect(hash(home)).toEqual(before);
  }
});

test("R55 缺少隔离目录、链接、未知版本或要求开启真实能力时拒绝，副本原样保留", () => {
  const home = fixture(), link = join(home, "link");
  symlinkSync(home, link);
  for (const args of [[], ["--dir", link], ["--dir", home, "--real"], ["--dir", join(home, "missing")]])
    expect(cli(...args).exitCode).not.toBe(0);
  unlinkSync(link);
  const db = new Database(join(home, "xuanwu.db"));
  db.run("update matter_schema set version=999"); db.close();
  const before = hash(home);
  expect(cli("--dir", home).exitCode).not.toBe(0);
  expect(hash(home)).toEqual(before);
});

test("R55 仅在影子库回放明确开放的来源，重放同一页不新增，不得扩大到第二个账号", async () => {
  const { inspectRecovery } = await import("./inspect.ts");
  const home = fixture(), before = hash(home);
  const stream = { source: "example", accountKey: "me", objectKey: "chat" };
  const page: SourceBatch = { ...stream, v: 1, next: { ...stream, coveredThrough: 2, cursor: "2", gap: null },
    messages: [{ nativeId: "a", revision: "1", visibility: "allowed", chatKey: "chat", actorKey: "me",
      recipientKey: "other", occurredAt: 1, receivedAt: 2, origin: "owner", direction: "outgoing", ref: "e", text: "私密资料" }] };
  expect(inspectRecovery(home, { stream, pages: [page,page] }).newEvents).toBe(1);
  expect(inspectRecovery(home).newEvents).toBe(0);
  expect(() => inspectRecovery(home, { stream, pages: [page, { ...page, accountKey: "elsewhere" }] })).toThrow();
  expect(hash(home)).toEqual(before);
});

test("R54 正常重启保留暂停，执行器失联不续旧轮、也不释放仍待查的工作区", async () => {
  const x = shop = await openShop({ ai: () => new Promise(() => {}) });
  await x.ask();
  await x.until(() => expect(x.asks).toHaveLength(1));
  await businessPause(x.b.core, 1, await x.b.turn("owner", "暂停 J1"));
  await x.b.reboot(500);
  expect(businessHeld(x.b.core, 1)).toBe(true);
  expect(x.asks).toHaveLength(1);
  expect(x.now()?.phase).toBe("unknown");
  expect(x.b.core.store.all("select * from delivery_claims")).toHaveLength(1);
  expect(x.orders).toHaveLength(0);
});

test("R54 不完整升级缺少交付模块，旧改动不能退化到普通 worker.resume", async () => {
  let starts = 0;
  b = await bench({ packages: [{ id: "dummy", actions: [], workers: [{ name: "code", level: "change", description: "假执行器",
    start() { throw Error("不应启动"); }, resume() { starts++; return { stop: async () => 0 }; } }] }] });
  const { store, jobs } = b.core;
  createDeliveryStore(store);
  const id = jobs.reserve("code", "旧工作", { byOwner: true });
  store.run("insert into delivery_attempts(attempt_id,delivery_id,rev,node_id,job_ref,state,created_at,updated_at) values('a','d',1,'local',?,'editing',1,1)", "J"+id);
  await b.reboot(60);
  expect(starts).toBe(0);
  expect(b.core.jobs.row(id).state).toBe("running");
});

test("R54 已停待办不能因旧倒数或审批恢复执行，不影响独立的新请求", async () => {
  b = await bench();
  const todo = b.todo(true);
  const message = { to: "小林", text: "旧稿" };
  b.core.gate.request("send_message", message, await b.turn("owner", "给小林发：旧稿", { todo }));
  b.end();
  b.core.store.run("update todos set state='stopped' where id=?", todo);
  await b.reboot(5);
  await b.pass(20);
  expect(b.state(1)).toBe("void");
  expect(b.world.effects()).toHaveLength(0);
  b.core.gate.request("send_message", { ...message, text: "新稿" }, await b.turn("owner", "给小林发：新稿"));
  await b.pass(15);
  expect(b.world.effects()).toHaveLength(1);
});

for (const downtime of [20, 200]) test(`R54 外发回音未知重启 ${downtime} 秒后只对账，不补发、不追加第二份回执`, async () => {
  b = await bench();
  const message = { to: "小林", text: "收到" };
  b.world.vanishNext = "send_message";
  b.core.gate.request("send_message", message, await b.turn("owner", "给小林发：收到"));
  b.end(); await b.pass(15);
  expect(b.state(1)).toBe("unclear");
  await b.reboot(downtime);
  if (downtime < 60) {
    expect(b.state(1)).toBe("unclear");
    const turn = await b.turn("owner", "核对 A1");
    await Promise.all([b.core.gate.check(1, turn), b.core.gate.check(1, turn)]);
  }
  expect(b.world.effects()).toHaveLength(1);
  expect(b.core.store.all("select * from journal where kind='receipt' and action=1")).toHaveLength(1);
  expect(b.state(1)).toBe("done");
});

for (const prior of ["started", "unclear"]) test(`R54 外部回执先落盘、旧动作状态 ${prior} 滞后时不能把已核实结果改回未知`, async () => {
  b = await bench();
  const { core } = b;
  core.gate.request("send_message", { to: "小林", text: "收到" }, await b.turn("owner", "给小林发：收到"));
  b.end(); await b.pass(15);
  expect(b.state(1)).toBe("done");
  core.store.run("update grants set state=? where id=1", prior);
  await b.reboot();
  expect(b.state(1)).toBe("done");
  expect(b.world.effects()).toHaveLength(1);
  expect(b.core.store.all("select * from journal where kind='unclear' and action=1")).toHaveLength(0);
});

test("R54 未核对完的倒数在停机期间已过期，不能续期成一张可批准的卡", async () => {
  b = await bench();
  const { core } = b;
  core.gate.request("send_message", { to: "小林", text: "收到" }, await b.turn("owner", "给小林发：收到"));
  core.store.run("update grants set asked=null where id=1");
  const expiry = core.gate.row(1).latest_at;
  b.end();
  await b.reboot(3600);
  expect(b.state(1)).toBe("late");
  expect(b.core.gate.row(1).latest_at).toBe(expiry);
  expect(b.core.gate.approve(1)).toBe(false);
  expect(b.world.effects()).toHaveLength(0);
});

test("R55 已落在 WAL 的新回执能核实，演练不打开源库或触碰其共享内存", async () => {
  const home = fixture(), db = new Database(join(home, "xuanwu.db"));
  try {
    db.run("pragma journal_mode=wal; pragma wal_autocheckpoint=0");
    db.run("insert into journal(kind,at,action,text) values('start',3,7,'')");
    db.run("insert into journal(kind,at,action,status,text) values('receipt',4,7,'done','私密回执')");
    const before = hash(home);
    const run = cli("--dir", home);
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString()).not.toContain("私密回执");
    expect(JSON.parse(run.stdout.toString()).unknownActions).toEqual([6]);
    expect(hash(home)).toEqual(before);
  } finally { db.close(); }
});

test("R08/55 Claude、Antigravity 和旧 Codex 即使会发消息也不能跨用插话，重启不补派", async () => {
  const { coderOf } = await import("../packages/coders.ts");
  const { codexManifest } = await import("../../providers/codex/factory.ts");
  const { asProviderId } = await import("../../providers/types.ts");
  for (const name of ["claude", "antigravity", "codex"]) {
    let sends = 0, hardStops = 0;
    const id = asProviderId(name), manifest = codexManifest();
    const coder = coderOf({ id, capabilities: [],
      manifest: { ...manifest, id, capabilities: { ...manifest.capabilities, sessions: { ...manifest.capabilities.sessions!, steerWhileRunning: name !== "codex" } } },
      async run() { return { runId: "managed", session: { provider: id, sessionId: "old", turnId: "first" } }; },
      async sendSessionMessage() { sends++; throw Error("不能借别家执行器"); },
      async interrupt() { hardStops++; },
    }, () => ({}));
    const run = coder.run({ cwd: tmpdir(), job: "J1", mode: "change", prompt: "看进展", whole: "看进展", step() {} });
    await Bun.sleep(2);
    expect(run.steer).toBeUndefined();
    run.detach?.();
    expect(sends + hardStops).toBe(0);
  }
});
