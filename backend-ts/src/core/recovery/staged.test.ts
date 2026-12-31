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
  expect(where.apply({ mode: "freeze" }).exitCode).toBe(0);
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
  const plan = { mode: "outbound" as const, grant: 1, stream, action: name, expires: now + 60000, reviewedThrough: 1 };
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
