import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Devices } from "../../app/devices.ts";
import { Door } from "../../app/door.ts";
import { bench, type Bench } from "../../exam/bench.ts";
import type { Coder } from "../code.ts";
import { openHands } from "../node/hands.ts";
import { startNode } from "../node/node.ts";
import { Nodes } from "../node/nodes.ts";
import { openBoundChanges } from "../node/boundChange.ts";
import type { ChangeStart } from "../node/deliveryChangeWire.ts";
import { factsKey } from "./changeEvidence.ts";
import type { ChangeFacts } from "./changeTypes.ts";

let dir = "", lab: Bench | undefined, door: Door | undefined, nodes: Nodes | undefined, remote: Awaited<ReturnType<typeof startNode>> | undefined;
afterEach(async () => {
  await remote?.stop();
  door?.close();
  nodes?.close();
  lab?.dispose();
  remote = door = nodes = lab = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});
const git = (repo: string, ...args: string[]) => {
  const got = Bun.spawnSync(["git", ...args], { cwd: repo, stderr: "pipe" });
  if (got.exitCode) throw new Error(got.stderr.toString());
  return got.stdout.toString().trim();
};
async function until(assert: () => void) {
  const end = Date.now() + 8000;
  for (;;) {
    try { assert(); return; }
    catch (error) { if (Date.now() >= end) throw error; lab!.core.tick(); await Bun.sleep(25); }
  }
}

test("受管改动只在指定节点开一次，丢启动回执且中枢重启后原机回执仍能验收", async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "xw-managed-remote-")));
  const home = join(dir, "far-home"), repo = join(home, "repo"), hubHome = join(dir, "hub-home");
  mkdirSync(repo, { recursive: true });
  mkdirSync(hubHome);
  git(repo, "init", "-qb", "main");
  git(repo, "config", "user.name", "Fake Editor");
  git(repo, "config", "user.email", "editor@example.invalid");
  writeFileSync(join(repo, "file.md"), "A");
  git(repo, "add", "--", "file.md");
  git(repo, "commit", "-qm", "A");
  const hubDir = join(dir, "hub"), devices = new Devices(hubDir, { now: Date.now });
  const hands = await openHands({ dir: hubDir, home: hubHome, now: Date.now, rules: () => ({}), coders: () => [], isolate: async () => false });
  const there = nodes = new Nodes({ dir: hubDir, hands, devices, rules: () => ({}), used() {}, changed() {} });
  const workspace = lab = await bench({ packages: there.packages(), changes: there, review: there });
  door = new Door({ get core() { return workspace.core; }, devices, nodes, port: 0, agents: () => ({ agents: [] }),
    skew: () => 0, used() {}, seen() {}, press: { card() {}, cancel() {}, stop: async () => "" }, changed() {} });
  const token = devices.add("隔离执行机", "node").token;
  door.refresh();
  let starts = 0, dropped = false, startReply: unknown;
  const complete = Promise.withResolvers<void>();
  const coder: Coder = { id: "codex", name: "Fake Editor", strictResume: true, managedWrite: true, run(input) {
    starts++;
    expect(input.cwd).toBe(repo);
    expect(input.thread).toBeUndefined();
    writeFileSync(join(repo, "file.md"), "B");
    git(repo, "add", "--", "file.md");
    git(repo, "commit", "-qm", "B");
    input.step({ thread: "writer-b", ran: { command: "bun test fixture.test.ts", code: 0 } });
    return { done: complete.promise.then(() => input.step({ said: "改完了" })), stop: async () => { complete.resolve(); return true; } };
  } };
  remote = await startNode({ dir: join(dir, "node"), home, hub: `http://127.0.0.1:${new URL(door.url!).port}`, token, coders: () => [coder],
    isolate: async () => false, log() {} });
  await until(() => expect(there.ready("隔离执行机")).toBe(true));
  const wire = (there as unknown as { hub: { request(id: string, method: string, args: unknown, wait?: number): Promise<unknown> } }).hub;
  const call = wire.request.bind(wire);
  wire.request = async (...args) => {
    const result = await call(...args);
    if (args[1] === "core.change.start" && !dropped) { startReply = result; dropped = true; throw new Error("模拟丢掉启动回复"); }
    return result;
  };
  const task = "按要求修复文件说明。验收：运行 fixture.test.ts";
  workspace.core.gate.request("job_code", { task, project: "~/repo", machine: "隔离执行机" }, await workspace.turn("owner", task));
  await workspace.pass(6);
  await until(() => {
    expect({ starts, dropped, startReply, phase: workspace.core.changes?.forJob(1)?.phase,
      reason: workspace.core.changes?.forJob(1)?.reason, gate: workspace.core.gate.open().map(row => [row.state, row.note]) })
      .toMatchObject({ starts: 1, dropped: true });
  });
  await workspace.reboot();
  complete.resolve();
  await until(() => expect(workspace.core.changes!.forJob(1)?.phase).toBe("checking"));
  const change = workspace.core.changes!.forJob(1)!;
  expect(change.candidate?.head).toBe(git(repo, "rev-parse", "HEAD"));
  expect(change.evidence).toMatchObject([{ command: "bun test fixture.test.ts", exitCode: 0, coversCandidate: true }]);
  expect(readFileSync(join(repo, "file.md"), "utf8")).toBe("B");
  expect(starts).toBe(1);
}, 20_000);

test("节点在取证时先收停止，开工重放和重启仍回原停止记录", async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "xw-change-stop-")));
  const facts: ChangeFacts = { root: dir, gitDir: join(dir, ".git"), commonDir: join(dir, ".git"),
    head: "a".repeat(40), branch: "refs/heads/main", objectFormat: "sha1", dirty: [], hasRemote: false };
  const link = { nodeId: "fake-node", jobRef: "J7", deliveryId: "delivery", rev: 2, attemptId: "attempt" };
  const request: ChangeStart = { v: 1, link, cwd: dir, task: "修改说明", gateRef: "A9", beforeKey: factsKey(facts),
    limit: "local", options: {}, block: [], expiresAt: Date.now() + 20_000 };
  const held = Promise.withResolvers<ChangeFacts>();
  let starts = 0;
  const make = () => openBoundChanges({ path: join(dir, "change.sqlite"), now: Date.now,
    inspect: () => held.promise, launch: () => { starts++; return { stop: async () => 0 }; } });
  const first = make();
  const opening = first.start(request, () => true, () => {});
  expect(await first.stop(link)).toMatchObject({ state: "stopped" });
  held.resolve(facts);
  expect(await opening).toMatchObject({ state: "stopped" });
  first.close();
  const restarted = make();
  try {
    expect(await restarted.start(request, () => true, () => {})).toMatchObject({ state: "stopped" });
    expect(await restarted.start({ ...request, link: { ...link, rev: 3 } }, () => true, () => {})).toMatchObject({ state: "unknown" });
    expect(starts).toBe(0);
  } finally { restarted.close(); }
});

test("中枢断线后，节点仍会按原本人会话的新输入叫停接手修改", async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "xw-owner-resumes-")));
  const facts: ChangeFacts = { root: dir, gitDir: join(dir, ".git"), commonDir: join(dir, ".git"),
    head: "a".repeat(40), branch: "refs/heads/main", objectFormat: "sha1", dirty: [], hasRemote: false };
  const link = { nodeId: "fake-node", jobRef: "J8", deliveryId: "takeover", rev: 1, attemptId: "first" };
  const request: ChangeStart = { v: 1, link, cwd: dir, task: "接手说明", gateRef: "A10", beforeKey: factsKey(facts),
    limit: "local", options: {}, block: [], expiresAt: Date.now() + 20_000,
    originalSession: { id: "owner-context", agent: "codex", checkpoint: "1".repeat(64) } };
  let online = true, originalIdle = true, stops = 0;
  const make = () => openBoundChanges({ path: join(dir, "change.sqlite"), now: Date.now,
    inspect: async () => facts, originalIdle: async () => originalIdle,
    launch: () => ({ stop: async () => { stops++; return 0; } }) });
  const runner = make();
  try {
    expect(await runner.start(request, () => online, () => {})).toMatchObject({ state: "running" });
    online = false;
    originalIdle = false;
    const end = Date.now() + 5000;
    while (!stops && Date.now() < end) await Bun.sleep(30);
    expect(stops).toBe(1);
    expect(runner.status(link)).toMatchObject({ state: "stopped" });
    expect(await runner.start(request, () => true, () => {})).toMatchObject({ state: "stopped" });
  } finally { runner.close(); }
}, 8000);
