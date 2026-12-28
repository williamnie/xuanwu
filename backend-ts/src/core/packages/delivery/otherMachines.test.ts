import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Devices } from "../../app/devices.ts";
import { Door } from "../../app/door.ts";
import { bench, type Bench } from "../../exam/bench.ts";
import type { Coder } from "../code.ts";
import { openBoundChanges } from "../node/boundChange.ts";
import type { ChangeStart } from "../node/deliveryChangeWire.ts";
import { openHands } from "../node/hands.ts";
import { startNode } from "../node/node.ts";
import { Nodes } from "../node/nodes.ts";
import { Projects } from "../projects/book.ts";
import { factsKey } from "./changeEvidence.ts";
import type { ChangeFacts, ChangeObservation } from "./changeTypes.ts";

/** 考题：派到别的电脑上改代码，跟在本机一样：谁都能派，照项目定的来，钟不准不碍事，那台重启了接着干。 */
setDefaultTimeout(20_000);
let dir = "", lab: Bench | undefined, door: Door | undefined, nodes: Nodes | undefined, projects: Projects | undefined, far: Awaited<ReturnType<typeof startNode>> | undefined;
afterEach(async () => {
  await far?.stop(); door?.close(); nodes?.close(); lab?.dispose(); projects?.close();
  far = door = nodes = lab = projects = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});
const NODE = "假的那台";
type Ask = Parameters<Coder["run"]>[0];
async function open(run: (ask: Ask, turn: number, commit: (text: string) => void) => ReturnType<Coder["run"]>, more: Partial<Coder> = {}) {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "xw-far-")));
  const home = join(dir, "far-home"), repo = join(home, "repo"), hub = join(dir, "hub"), near = join(dir, "near");
  mkdirSync(repo, { recursive: true }); mkdirSync(near);
  const git = (...args: string[]) => {
    const got = Bun.spawnSync(["git", ...args], { cwd: repo, stderr: "pipe" });
    if (got.exitCode) throw new Error(got.stderr.toString());
    return got.stdout.toString().trim();
  };
  git("init", "-qb", "main"); git("config", "user.name", "Fixture"); git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(repo, "a.md"), "A"); git("add", "a.md"); git("commit", "-qm", "A");
  const commit = (text: string) => { writeFileSync(join(repo, "a.md"), text); git("add", "a.md"); git("commit", "-qm", text); };
  const asks: Ask[] = [];
  const coder: Coder = { id: "claude", name: "Claude", ...more, run(ask) { asks.push(ask); return run(ask, asks.length, commit); } };
  const devices = new Devices(hub, { now: Date.now }), book = projects = new Projects(hub, { now: Date.now, here: "本机", reserved: () => [] });
  const hands = await openHands({ dir: hub, home: near, now: Date.now, rules: () => ({}), coders: () => [], isolate: async () => false });
  const there = nodes = new Nodes({ dir: hub, hands, devices, projects: () => book, rules: () => ({}), used() {}, changed() {} });
  const b = lab = await bench({ packages: there.packages(), changes: there, review: there });
  door = new Door({ core: b.core, devices, nodes: there, port: 0, agents: () => ({ agents: [] }), skew: () => 0, used() {}, seen() {},
    press: { card() {}, cancel() {}, stop: async () => "" }, changed() {} });
  const token = devices.add(NODE, "node").token;
  door.refresh();
  const connect = async () => {
    far = await startNode({ dir: join(dir, "node"), home, hub: `http://127.0.0.1:${new URL(door!.url!).port}`, token, coders: () => [coder], isolate: async () => false, log() {} });
    await until(() => expect(there.ready(NODE)).toBe(true));
  };
  await connect();
  return { b, there, book, asks, git, home, repo, connect, changes: () => b.core.changes!,
    async say(args: Record<string, unknown> = {}) {
      const task = "改说明文件；验收：检查说明文件";
      b.core.gate.request("job_code", { project: "~/repo", machine: NODE, task, ...args }, await b.turn("owner", task));
      b.end(); await b.pass(6);
    } };
}
async function until(check: () => unknown) {
  const end = Date.now() + 8000;
  for (;;) try { lab!.core.tick(); check(); return; } catch (error) { if (Date.now() > end) throw error; await Bun.sleep(25); }
}

test("点名派给那台的 Claude，照样开工、改完等验收", async () => {
  const x = await open((ask, _turn, commit) => { commit("B"); ask.step({ thread: "那边的", said: "改完了" }); return { done: Promise.resolve(), stop: async () => true }; });
  await x.say({ agent: "claude" });
  await until(() => expect(["checking", "blocked"]).toContain(x.changes().forJob(1)?.phase ?? ""));
  expect(x.changes().forJob(1)).toMatchObject({ phase: "checking", candidate: { head: x.git("rev-parse", "HEAD") } });
  expect(x.asks[0].managedEdit).toBeUndefined();
});

test("那台没装点名的那个，说清楚是哪台没装，不说笼统的接不了", async () => {
  const x = await open(() => ({ done: Promise.resolve(), stop: async () => true }));
  await x.say({ agent: "codex" });
  await until(() => expect(x.changes().forJob(1)?.phase).toBe("blocked"));
  expect(x.changes().forJob(1)?.reason).toContain("Codex");
  expect(x.asks).toHaveLength(0);
});

test("主人给项目定了用谁、什么模型、想多深，派到那台也照着来；这一次另外说的优先", async () => {
  const x = await open((ask, turn, commit) => { commit(`第 ${turn} 次`); ask.step({ thread: `那边的 ${turn}`, said: "改完了" }); return { done: Promise.resolve(), stop: async () => true }; });
  x.book.report(NODE, x.home, [{ path: x.repo, remote: null, usedAt: Date.now() }], []);
  x.book.set(x.book.all()[0].id, { agent: "claude", model: "opus-fixture", effort: "high" });
  await x.say();
  await until(() => expect(x.changes().forJob(1)?.phase).toBe("checking"));
  expect(x.asks[0]).toMatchObject({ model: "opus-fixture", effort: "high" });
  await x.say({ model: "这次用的" });
  await until(() => expect(x.changes().forJob(2)?.phase).toBe("checking"));
  expect(x.asks[1]).toMatchObject({ model: "这次用的", effort: "high" });
});

test("那台改到一半重启，接着原来的对话干完，重启前跑过的检查也还在", async () => {
  const x = await open((ask, turn, commit) => {
    ask.step({ thread: "那边的", ran: { command: "bun test a.test.ts", code: turn === 1 ? 1 : 0 } });
    if (turn === 1) return { done: new Promise(() => undefined), stop: async () => true };
    commit("B");
    ask.step({ said: "改完了" });
    return { done: Promise.resolve(), stop: async () => true };
  });
  await x.say();
  await until(() => expect(x.asks).toHaveLength(1));
  await far!.stop();
  await x.connect();
  await until(() => expect(x.changes().forJob(1)?.phase).toBe("checking"));
  expect(x.asks).toHaveLength(2);
  expect(x.asks[1].thread).toBe("那边的");
  expect(x.changes().forJob(1)!.evidence.map(one => one.exitCode)).toEqual([1, 0]);
});

// —— 只看那台自己记的账 ——

const LINK = { nodeId: "fake-node", jobRef: "J7", deliveryId: "delivery", rev: 1, attemptId: "first" };
function bound() {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "xw-bound-")));
  const facts: ChangeFacts = { root: dir, gitDir: join(dir, ".git"), commonDir: join(dir, ".git"), head: "a".repeat(40), branch: "refs/heads/main", objectFormat: "sha1", dirty: [], hasRemote: false };
  const request = (attemptId = "first", now = Date.now()): ChangeStart => ({ v: 1, link: { ...LINK, attemptId }, cwd: dir, task: "修改说明", gateRef: "A9", beforeKey: factsKey(facts), limit: "local", options: {}, block: [], expiresAt: now + 45_000 });
  const runs: Array<{ how: string; observe(fact: ChangeObservation): void; finish(ok: boolean, said: string): void }> = [];
  const make = (more: { now?: () => number; resumable?: boolean; stop?: () => Promise<number> } = {}) => openBoundChanges({
    path: join(dir, "change.sqlite"), now: more.now ?? Date.now, inspect: async () => facts,
    launch: (_ask, _before, observe, finish) => { runs.push({ how: "launch", observe, finish }); return { stop: more.stop ?? (async () => 0), pause() {} }; },
    resume: (_ask, _before, observe, finish) => { if (!more.resumable) return undefined; runs.push({ how: "resume", observe, finish }); return { stop: async () => 0, pause() {} }; },
  });
  return { request, make, runs };
}
const quiet = () => undefined;

test("两台的钟差一分钟，照样开得了工", async () => {
  for (const skew of [-10 * 60_000, -60_000, 60_000, 10 * 60_000]) {
    const { request, make } = bound(), runner = make({ now: () => Date.now() + skew });
    try { expect(await runner.start(request(), () => true, quiet)).toMatchObject({ state: "running" }); } finally { runner.close(); }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("那台收到以后自己拖太久，或者中途断开，就不开工", async () => {
  let now = 1_000_000, online = true;
  const { request, make, runs } = bound();
  const slow = make({ now: () => now += 30_000 });
  try { expect(await slow.start(request("slow", now), () => true, quiet)).toMatchObject({ state: "notStarted" }); } finally { slow.close(); }
  const cut = make();
  try {
    const opening = cut.start(request("cut"), () => online, quiet);
    online = false;
    expect(await opening).toMatchObject({ state: "notStarted" });
  } finally { cut.close(); }
  expect(runs).toHaveLength(0);
});

test("那台重启后问一声就接着干，不会开第二份；做完的回执带着重启前的检查", async () => {
  const { request, make, runs } = bound(), first = make();
  await first.start(request(), () => true, quiet);
  runs[0].observe({ agent: "codex", thread: "原对话", ran: { command: "echo 看一眼", code: 0 } });
  first.close();
  const again = make({ resumable: true });
  try {
    expect(again.status(LINK)).toMatchObject({ state: "running" });
    expect(again.status(LINK)).toMatchObject({ state: "running" });
    expect(runs.map(one => one.how)).toEqual(["launch", "resume"]);
    runs[1].finish(true, "做完了");
    await Bun.sleep(5);
    expect(again.status(LINK)).toMatchObject({ state: "done", ok: true, thread: "原对话", agent: "codex", evidence: [{ command: "echo 看一眼", code: 0 }] });
  } finally { again.close(); }
});

test("那台重启后接不上的，主人叫停就算停，目录让给下一件；叫停过的不会自己又干起来", async () => {
  const { request, make, runs } = bound(), first = make({ stop: async () => 1 });
  await first.start(request(), () => true, quiet);
  expect(await first.stop(LINK)).toMatchObject({ state: "unknown" });
  first.close();
  const again = make({ resumable: true });
  try {
    expect(again.status(LINK)).toMatchObject({ state: "unknown" });
    expect(runs.map(one => one.how)).toEqual(["launch"]);
    expect(await again.stop(LINK)).toMatchObject({ state: "stopped", reason: expect.stringContaining("重启过") });
    expect(await again.start(request("second"), () => true, quiet)).toMatchObject({ state: "running" });
  } finally { again.close(); }
});

test("那台重启后第一句就是叫停的，不会先接着干再停", async () => {
  const { request, make, runs } = bound(), first = make();
  await first.start(request(), () => true, quiet);
  first.close();
  const again = make({ resumable: true });
  try {
    expect(await again.stop(LINK)).toMatchObject({ state: "stopped" });
    expect(runs.map(one => one.how)).toEqual(["launch"]);
    expect(again.status(LINK)).toMatchObject({ state: "stopped" });
  } finally { again.close(); }
});
