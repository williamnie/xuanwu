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
import { remotePackage } from "../remote/remote.ts";
import { readSubjects, writeSubject } from "../../subjectRoutes.ts";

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

test("配对节点真的读原会话并接手；中枢断线时主人再写，节点自己停下", async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "xw-remote-takeover-")));
  const home = join(dir, "node-home"), repo = join(home, "repo"), hub = join(dir, "hub");
  const ownId = "01a2a1c7-87c5-7e23-b056-43fb3a0ced27";
  const transcript = join(home, ".codex/sessions/2026/12/22"), hooks = join(home, ".xuanwu/agent-hooks");
  for (const folder of [repo, transcript, hooks]) mkdirSync(folder, { recursive: true });
  git(repo, "init", "-qb", "main"); git(repo, "config", "user.name", "Fixture"); git(repo, "config", "user.email", "fixture@example.invalid");
  writeFileSync(join(repo, "guide.md"), "A"); git(repo, "add", "--", "guide.md"); git(repo, "commit", "-qm", "A");
  const now = Date.now(), when = (at: number) => new Date(at).toISOString(), record = join(hooks, `state-codex-${ownId}.json`);
  const active = (prompt: number) => writeFileSync(record, JSON.stringify({
    session_id: ownId, cwd: repo, prompt_at: when(prompt), stop_at: when(now - 1000),
  }));
  active(now - 10_000);
  writeFileSync(join(transcript, `rollout-2026-12-22-${ownId}.jsonl`), [
    { type: "session_meta", timestamp: when(now - 10_000), payload: { id: ownId, originator: "codex_cli_rs", source: "cli", thread_source: "user" } },
    { type: "response_item", timestamp: when(now - 10_000), payload: { type: "message", role: "user", content: [{ type: "input_text", text: "请修改说明文件" }] } },
    { type: "response_item", timestamp: when(now - 1000), payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "这一轮停了" }] } },
  ].map(row => JSON.stringify(row)).join("\n") + "\n");
  const hands = await openHands({ dir: hub, home: join(dir, "hub-home"), now: Date.now, rules: () => ({}), coders: () => [], isolate: async () => false });
  const devices = new Devices(hub, { now: Date.now }), there = nodes = new Nodes({ dir: hub, devices, hands, rules: () => ({}), used() {}, changed() {} });
  const own = remotePackage({ dir: join(hub, "remote"), now: Date.now, sites: () => there.sites() });
  const b = lab = await bench({ packages: [...there.packages(), own], review: there, changes: there });
  door = new Door({ core: b.core, devices, nodes: there, port: 0, agents: () => ({ agents: [] }), skew: () => 0, used() {}, seen() {},
    press: { card() {}, cancel() {}, stop: async () => "" }, changed() {} });
  const token = devices.add("接手试验机", "node").token;
  door.refresh();
  let starts = 0, stops = 0, online = true;
  const stream = new AbortController(), released = Promise.withResolvers<void>();
  const probe: typeof fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    if (!online) return new Response("隔离断线", { status: 503 });
    if (String(input).endsWith("/api/nodes/agent/stream")) return fetch(input, { ...init, signal: AbortSignal.any([init!.signal!, stream.signal]) });
    return fetch(input, init);
  }, { preconnect: () => {} });
  const coder: Coder = { id: "codex", name: "fixture", strictResume: true, managedWrite: true, run(input) {
    expect(input.thread).toBeUndefined();
    starts++;
    writeFileSync(join(repo, "guide.md"), "由接手会话写下，保留现场");
    return { done: released.promise, stop: async () => { stops++; released.resolve(); return true; } };
  } };
  remote = await startNode({ dir: join(dir, "node"), home, hub: `http://127.0.0.1:${new URL(door.url!).port}`, token,
    coders: () => [coder], fetch: probe, isolate: async () => false, log() {} });
  await until(() => expect(there.ready("接手试验机")).toBe(true));
  const [session] = await own.reviewSessions!();
  const owner = { actor: "device:fixture", device: { id: "fixture", name: "测试手机" }, current: () => true };
  const { version } = await (await readSubjects(b.core, "subjects", new URL(`http://localhost/api/subjects?view=commits&key=${session.key}`), owner)).json();
  const reply = await writeSubject(b.core, { op: "takeover", subjectKey: session.key, version, requestId: "remote-handover-fixture", instruction: "继续修改 guide.md" }, owner);
  expect(reply.status).toBe(200);
  const { result } = await reply.json();
  expect(b.core.gate.approve(Number(result.actionRef.slice(1)), owner.device.id)).toBe(true);
  await b.pass(5);
  await b.pass(2);
  await until(() => expect(starts).toBe(1));
  online = false; stream.abort();
  active(Date.now());
  await until(() => expect(stops).toBe(1));
  expect(readFileSync(join(repo, "guide.md"), "utf8")).toBe("由接手会话写下，保留现场");
  expect(starts).toBe(1);
}, 20_000);

test("带图片的远端看板任务丢了开工回执仍能取证，补做收到失败项和原图", async () => {
  const { issuesPackage } = await import("../issues/issues.ts");
  dir = realpathSync(mkdtempSync(join(tmpdir(), "issue-remote-repair-")));
  const home = join(dir, "far"), repo = join(home, "repo"), hub = join(dir, "hub"), near = join(dir, "near");
  mkdirSync(repo, { recursive: true });
  mkdirSync(near);
  git(repo, "init", "-qb", "main");
  git(repo, "config", "user.name", "Fake Editor");
  git(repo, "config", "user.email", "fixture@example.invalid");
  writeFileSync(join(repo, "export.md"), "A");
  git(repo, "add", "export.md");
  git(repo, "commit", "-qm", "A");
  const devices = new Devices(hub, { now: Date.now });
  const hands = await openHands({ dir: hub, home: near, now: Date.now, rules: () => ({}), coders: () => [], isolate: async () => false });
  const there = nodes = new Nodes({ dir: hub, hands, devices, rules: () => ({}), used() {}, changed() {} });
  const b = lab = await bench({ packages: there.packages(), changes: there, review: there });
  const { Attachments } = await import("../../attachments.ts");
  const uploads = new Attachments(join(hub, "uploads"), join(hub, "work"), b.core.store);
  const pack = issuesPackage({ dir: join(hub, "issues"), now: Date.now, attachments: () => uploads, own: () => undefined, home: name => there.homeOf(name) });
  b.core.plug(pack);
  door = new Door({ core: b.core, devices, nodes, port: 0, agents: () => ({ agents: [] }), skew: () => 0, used() {}, seen() {},
    press: { card() {}, cancel() {}, stop: async () => "" }, changed() {} });
  const token = devices.add("图片节点", "node").token;
  door.refresh();
  const starts: Array<Parameters<Coder["run"]>[0]> = [];
  const coder: Coder = { id: "codex", name: "假编辑", strictResume: true, managedWrite: true, run(job) {
    starts.push(job);
    writeFileSync(join(repo, "export.md"), "编辑 " + starts.length);
    git(repo, "add", "export.md");
    git(repo, "commit", "-qm", "edit " + starts.length);
    job.step({ thread: "author", said: "已返回检查结果", ran: { command: "bun test export.test.ts", code: starts.length === 1 ? 1 : 0 } });
    return { done: Promise.resolve(), stop: async () => true };
  } };
  remote = await startNode({ dir: join(dir, "node"), home, hub: "http://127.0.0.1:" + new URL(door.url!).port, token,
    coders: () => [coder], isolate: async () => false, log() {} });
  await until(() => expect(there.ready("图片节点")).toBe(true));
  const wire = (there as unknown as { hub: { request(id: string, method: string, args: unknown, wait?: number): Promise<unknown> } }).hub;
  const call = wire.request.bind(wire);
  let lost = false;
  wire.request = async (...args) => {
    const result = await call(...args);
    if (args[1] === "core.change.start" && !lost) { lost = true; throw new Error("模拟开工回执丢失"); }
    return result;
  };
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const file = await uploads.add(new File([png], "image.png"));
  const page = pack.page!;
  await page.press({ act: "create", project: "~/repo", machine: "图片节点", goal: "按截图修复导出时间", files: [file.id], queue: true });
  await b.pass(6);
  const changes = b.core.changes!;
  for (const job of [1, 2]) {
    await until(() => expect(["checking", "blocked", "failed"]).toContain(changes.forJob(job)?.phase ?? ""));
    const view = changes.forJob(job)!;
    expect(view.phase).toBe("checking");
    expect(view.evidence).toHaveLength(1);
    expect(view.evidence[0]).toMatchObject({ coversCandidate: true, exitCode: job === 1 ? 1 : 0 });
    const run = starts[job - 1];
    expect(run.images).toHaveLength(1);
    expect(run.images![0].startsWith(join(dir, "node/work/"))).toBe(true);
    expect(readFileSync(run.images![0]).equals(png)).toBe(true);
    expect(run.prompt).toContain(run.images![0]);
    expect(run.prompt).not.toContain(hub);
    if (job === 2) {
      expect(run.prompt).toContain("末尾多了两位小数");
      expect(run.thread).toBe("author");
    }
    changes.check({ deliveryId: view.deliveryId, rev: view.rev, candidateId: view.candidateId!, attemptId: view.attemptId,
      items: [{ requirementId: "r1", verdict: job === 1 ? "fail" : "pass", refs: [view.evidence[0].id], reason: job === 1 ? "末尾多了两位小数" : "格式正确" }] }, view.attemptId);
  }
  await until(() => expect(changes.forJob(2)?.phase).toBe("delivered"));
  expect(starts).toHaveLength(2);
  expect(lost).toBe(true);
  await page.press({ act: "move", issues: [1], to: "triage" });
  await page.press({ act: "move", issues: [1], to: "queued", note: "再核对日期" });
  await b.pass(6);
  await until(() => expect(changes.forJob(3)?.phase).toBe("checking"));
  expect(starts).toHaveLength(3);
  expect(starts[2].thread).toBe("author");
  expect(starts[2].prompt).toContain("再核对日期");
}, 30_000);
