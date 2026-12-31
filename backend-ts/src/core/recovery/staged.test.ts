import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Type } from "typebox";
import { Store } from "../db.ts";
import { snapshot } from "../backup/snapshot.ts";
import { printOf } from "../gateRows.ts";
import type { SourceBatch } from "../matters/contracts.ts";
import type { Action } from "../package.ts";

const dirs: string[] = [];
const stream = { source: "fake", accountKey: "me", objectKey: "chat" };
const page: SourceBatch = { ...stream, v: 1, next: { ...stream, cursor: "2", coveredThrough: 2, gap: null },
  messages: [{ nativeId: "a", revision: "1", visibility: "allowed", chatKey: "chat", actorKey: "person", recipientKey: "me",
    occurredAt: 1, receivedAt: 2, origin: "other", direction: "incoming", ref: "e", text: "不能输出原件" }] };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function setup() {
  const home = mkdtempSync(join(tmpdir(), "staged-")), dir = join(home, "hub");
  dirs.push(home);
  mkdirSync(dir);
  const db = () => new Store(join(dir, "xuanwu.db"));
  db().close();
  const run = (...args: string[]) => Bun.spawnSync([process.execPath, "--no-env-file", "run", ...args], {
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: tmpdir() }, timeout: 4000,
  });
  const apply = (plan: object) => {
    const file = join(home, "plan.json");
    writeFileSync(file, JSON.stringify(plan), { mode: 0o600 });
    return run(join(import.meta.dir, "../main.ts"), "recover", "--dir", dir, "--apply", file);
  };
  return { home, dir, db, apply, run };
}

test("R55 旧备份恢复前先比对停机后的回执、暂停、未决动作和来源证据，不能以旧库覆盖", () => {
  const where = setup(), { dir, run, db } = where;
  snapshot(where, Date.now());
  const newer = db();
  newer.insert("journal", { kind: "mark", text: "business-hold:J1", status: "paused-command", at: Date.now() });
  newer.insert("grants", { kind: "once", action: "fake_send", state: "unclear", created_at: 1, updated_at: 1 });
  newer.close();
  const restore = run(join(import.meta.dir, "../backup/restore.ts"), "--dir", dir);
  expect(restore.exitCode).not.toBe(0);
  const kept = db();
  try {
    expect(kept.get("select status from journal where kind='mark'")?.status).toBe("paused-command");
    expect(kept.get("select state from grants")?.state).toBe("unclear");
  } finally { kept.close(); }
});

test("R55 冷启动封存后只允许本人指定来源补收，拒绝混入、重放、并发写和新版本降级", async () => {
  const where = setup();
  const freeze = where.apply({ mode: "freeze" });
  expect(freeze.exitCode).toBe(0);
  const { requireNormalStartup } = await import("./staged.ts");
  expect(() => requireNormalStartup(where.dir)).toThrow(/恢复|核对/);
  const permit = { mode: "receive", stream, pages: [page], expires: Date.now() + 30_000 };
  expect(where.apply({ ...permit, pages: [page, { ...page, accountKey: "other" }] }).exitCode).not.toBe(0);
  const lock = where.db();
  expect(where.apply(permit).exitCode).not.toBe(0);
  expect(lock.get("select count(*) n from source_events")!.n).toBe(0);
  lock.close();
  for (const expected of [1, 0]) {
    const result = where.apply(permit);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).not.toContain("不能输出原件");
    expect(JSON.parse(result.stdout.toString()).newEvents).toBe(expected);
  }
  expect(where.apply({ ...permit, expires: 1 }).exitCode).not.toBe(0);
  const final = where.db();
  expect(final.get("select cursor from source_offsets")?.cursor).toBe("2");
  final.run("update matter_schema set version=100");
  final.close();
  const file = join(where.dir, "xuanwu.db"), old = readFileSync(file);
  expect(where.apply(permit).exitCode).not.toBe(0);
  expect(readFileSync(file)).toEqual(old);
  expect(() => requireNormalStartup(where.dir)).toThrow();
});

test("R55 限定动作沿 Gate 留回执，只放行指定账号的原批准。旧节点、过期、未知、已撤销的均不重派", async () => {
  const where = setup(), now = Date.now();
  const epoch = JSON.parse(where.apply({ mode: "freeze" }).stdout.toString()).epoch;
  expect(where.apply({ mode: "receive", stream, pages: [page], expires: now + 60000 }).exitCode).toBe(0);
  const db = where.db(), args = { text: "已核实", chat: "chat" }, name = "fake_send";
  const mail = db.insert("inbox", { who: "other", name: "人", body: "原件", channel: "fake", said_at: 1, received_at: 2, state: "done" });
  db.run("insert into source_inbox values (1,?)", mail);
  for (let i = 1; i <= 3; i++) db.insert("grants", { kind: "once", action: name, args: JSON.stringify(args), print: printOf(name,args),
    state: "counting", cause: JSON.stringify({ approved: true, from: "other", mails: [mail], turn: i, byOwner: false }),
    created_at: now, updated_at: now, asked: "yes", shown_at: now, due_at: now, latest_at: i === 3 ? 1 : now + 60000 });
  db.close();
  const { runStage } = await import("./staged.ts");
  const seen: string[] = [];
  const action: Action = { name, level: "send", description: "假渠道", params: Type.Object({}), preview: () => "核实的答复",
    async run(_, id) { seen.push(id); throw Error("回执未到"); } };
  const adapter = { stream, version: 1, action, attemptReceipts: true };
  const plan = { mode: "outbound" as const, epoch, grant: 1, stream, action: name, expires: now + 60000, reviewedThrough: 1 };
  await expect(runStage(where, plan, { ...adapter, attemptReceipts: false })).rejects.toThrow();
  await expect(runStage(where, { ...plan, stream: { ...stream, accountKey: "other" } }, adapter)).rejects.toThrow();
  await expect(runStage(where, { ...plan, grant: 3 }, adapter)).rejects.toThrow();
  expect(seen).toEqual([]);
  await runStage(where, plan, adapter);
  await expect(runStage(where, plan, adapter)).rejects.toThrow();
  expect(seen).toEqual(["A1"]);
  const after = where.db();
  try {
    expect(after.get("select state from grants where id=1")?.state).toBe("unclear");
    expect(after.get("select state from grants where id=2")?.state).toBe("counting");
  } finally { after.close(); }
  expect(where.apply({ mode: "resume", expires: now + 60000 }).exitCode).not.toBe(0);
});

test("R55 恢复落盘后冷启动保持封存，旧库先校验和备份，核对完才能恢复且旧解除决定不复活", async () => {
  const where = setup(), initial = where.db();
  initial.run("update matter_schema set version=5");
  initial.close();
  snapshot(where, Date.now());
  expect(where.run(join(import.meta.dir, "../backup/restore.ts"), "--dir", where.dir).exitCode).toBe(0);
  const { requireNormalStartup } = await import("./staged.ts");
  expect(() => requireNormalStartup(where.dir)).toThrow(/暂停|恢复/);
  const before = JSON.parse(readFileSync(join(where.dir, "recovery-hold.json"), "utf8"));
  const expires = Date.now() + 60000;
  expect(where.apply({ mode: "resume", epoch: before.epoch, expires }).exitCode).not.toBe(0);
  const result = where.apply({ mode: "upgrade", epoch: before.epoch, expires });
  expect(result.exitCode).toBe(0);
  const after = JSON.parse(result.stdout.toString());
  expect(after).toMatchObject({ mode: "upgraded", before: 5, after: 6 });
  expect(after.epoch).not.toBe(before.epoch);
  expect(() => requireNormalStartup(where.dir)).toThrow();
  expect(where.apply({ mode: "resume", epoch: before.epoch, expires }).exitCode).not.toBe(0);
  expect(where.apply({ mode: "resume", epoch: after.epoch, expires }).exitCode).toBe(0);
  expect(() => requireNormalStartup(where.dir)).not.toThrow();
  expect(where.apply({ mode: "freeze" }).exitCode).toBe(0);
  expect(where.apply({ mode: "resume", epoch: after.epoch, expires }).exitCode).not.toBe(0);
});

test("R55 只放行原受管动作，主人暂停或新证据使复查过期，不碰另一个排队动作", async () => {
  const where = setup(), now = Date.now();
  const freeze = where.apply({ mode: "freeze" });
  expect(freeze.exitCode).toBe(0);
  expect(where.apply({ mode: "receive", stream, pages: [page], expires: now + 60000 }).exitCode).toBe(0);
  const db = where.db(), args = { project: "fake" }, name = "managed_edit";
  const mail = db.insert("inbox", { who: "other", name: "人", body: "原件", channel: "fake", said_at: 1, received_at: 2, state: "done" });
  db.run("insert into source_inbox values (1,?)", mail);
  for (const state of ["counting", "void"]) db.insert("grants", { kind: "once", action: name, args: JSON.stringify(args),
    print: printOf(name,args), state, cause: JSON.stringify({ approved: true, from: "other", mails: [mail], turn: 1, byOwner: false }),
    created_at: now, updated_at: now, asked: "yes", shown_at: now, due_at: now, latest_at: now + 60000 });
  db.close();
  const { runStage } = await import("./staged.ts");
  let calls = 0;
  const action: Action = { name, level: "change", description: "假执行器", params: Type.Object({}), preview: () => "受管补做",
    async run() { calls++; return { ok: true, text: "已处理" }; } };
  const adapter = { stream, version: 1, action, attemptReceipts: true };
  const plan = { mode: "managed" as const, grant: 1, stream, action: name, expires: now + 60000, reviewedThrough: 1,
    epoch: JSON.parse(freeze.stdout.toString()).epoch };
  await expect(runStage(where, { ...plan, grant: 2 }, adapter)).rejects.toThrow();
  await expect(runStage(where, { ...plan, reviewedThrough: 0 }, adapter)).rejects.toThrow();
  await expect(runStage(where, { ...plan, epoch: "上次的" }, adapter)).rejects.toThrow();
  expect(calls).toBe(0);
  expect(await runStage(where, plan, adapter)).toMatchObject({ mode: "managed", grant: 1, state: "done" });
  expect(calls).toBe(1);
});

test("R55 主库与渠道快照不同步时不覆盖最新渠道游标", () => {
  const where = setup();
  const dir = join(where.dir, "chats");
  mkdirSync(dir);
  const path = join(dir, "dingtalk.db");
  const db = new Database(path, { create: true });
  db.run("create table messages(body text); create table meta(key text,value text); insert into meta values ('cursor','1')");
  db.close();
  snapshot(where, Date.now());
  const changed = new Database(path);
  changed.run("update meta set value='2' where key='cursor'");
  changed.close();
  const result = where.run(join(import.meta.dir, "../backup/restore.ts"), "--dir", where.dir);
  expect(result.exitCode).not.toBe(0);
  const kept = new Database(path, { readonly: true });
  try { expect(kept.query("select value from meta where key='cursor'").values()).toEqual([["2"]]); } finally { kept.close(); }
});

test("R55 真正的 Hub 启动入口在封存标记前停下，核回原回执且过期旧授权失效后才可解除", async () => {
  const where = setup(), now = Date.now();
  const { epoch } = JSON.parse(where.apply({ mode: "freeze" }).stdout.toString());
  const blocked = where.run(join(import.meta.dir, "../main.ts"), "hub", "--dir", where.dir);
  expect(blocked.exitCode).not.toBe(0);
  expect(blocked.stderr.toString()).toContain("暂停");
  const db = where.db();
  for (const [id, state] of [[1, "started"], [2, "unclear"], [3, "counting"]] as const) {
    db.insert("grants", { id, kind: "once", state, action: "fake_send", created_at: 1, updated_at: 1, latest_at: 2 });
    if (id !== 3) db.insert("journal", { kind: "start", action: id, at: 1 });
  }
  db.insert("journal", { kind: "receipt", action: 1, at: 2, status: "done" });
  db.close();
  const plan = { mode: "reconcile", epoch, expires: now + 60000 };
  const audit = where.apply(plan);
  expect(audit.exitCode).toBe(0);
  expect(JSON.parse(audit.stdout.toString())).toMatchObject({ recovered: 1, expired: 1, unknown: [2] });
  expect(where.apply({ ...plan, mode: "resume" }).exitCode).not.toBe(0);
  const after = where.db();
  expect(after.all("select state from grants order by id").map(r => r.state)).toEqual(["done", "unclear", "late"]);
  after.insert("journal", { kind: "receipt", action: 2, at: 3, status: "failed" });
  after.close();
  expect(where.apply(plan).exitCode).toBe(0);
  expect(where.apply({ ...plan, mode: "resume" }).exitCode).toBe(0);
});

test("R55 试升级故障只留下受保护的备份，源库版本和已提交的新证据不变", async () => {
  const where = setup(), db = where.db();
  db.run("update matter_schema set version=5");
  db.run("create table old_matter_obligations (dummy text)");
  db.insert("journal", { kind: "mark", text: "business-hold:J7", status: "paused-command", at: 1 });
  db.close();
  const { epoch } = JSON.parse(where.apply({ mode: "freeze" }).stdout.toString());
  const args = { mode: "upgrade", epoch, expires: Date.now() + 60000 };
  expect(where.apply(args).exitCode).not.toBe(0);
  const current = new Database(join(where.dir, "xuanwu.db"), { readonly: true });
  try {
    expect(current.query("select version from matter_schema").values()).toEqual([[5]]);
    expect(current.query("select status from journal").values()).toEqual([["paused-command"]]);
  } finally { current.close(); }
  const { requireNormalStartup } = await import("./staged.ts");
  expect(() => requireNormalStartup(where.dir)).toThrow(/暂停/);
});
