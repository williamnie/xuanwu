import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Devices } from "../../app/devices.ts";
import { Door } from "../../app/door.ts";
import { type Bench, bench } from "../../exam/bench.ts";
import type { Coder } from "../code.ts";
import { openHands } from "../node/hands.ts";
import { startNode } from "../node/node.ts";
import { Nodes } from "../node/nodes.ts";

type Start = Parameters<Coder["run"]>[0];
let dir: string, repo: string, sha: string, b: Bench | undefined, nodes: Nodes | undefined;
let hands: Awaited<ReturnType<typeof openHands>> | undefined;
let door: Door | undefined, remote: Awaited<ReturnType<typeof startNode>> | undefined;
let starts: Array<{ agent: string; input: Start }>;
let release: (() => void) | undefined;
const file = "docs/export.md";
const git = (...args: string[]) => {
  const got = Bun.spawnSync(["git", ...args], { cwd: repo, stderr: "pipe" });
  if (got.exitCode !== 0) throw new Error(got.stderr.toString());
  return got.stdout.toString().trim();
};
const input = () => ({
  source: "chat" as const, sourceKey: "chat:42", target: { nodeId: "local", cwd: "~/repo", authorAgent: "author" },
  oid: sha, paths: [file], requirements: ["明确说明时间必须用秒"],
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "xuanwu-review-"));
  repo = join(dir, "repo");
  mkdirSync(join(repo, "docs"), { recursive: true });
  git("init", "-qb", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  for (const [body, title] of [["单位没定", "A"], ["单位是毫秒", "作者说完全正确"], ["单位是秒", "C"]]) {
    writeFileSync(join(repo, file), body);
    git("add", "--", file);
    git("commit", "-qm", title);
    if (title !== "A" && title !== "C") sha = git("rev-parse", "HEAD");
  }
  writeFileSync(join(repo, file), "未提交内容");
  starts = [];
});

afterEach(async () => {
  await remote?.stop();
  door?.close();
  b?.dispose();
  nodes?.close();
  hands?.closeReviews();
  b = nodes = hands = release = undefined;
  remote = door = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const reviewer = (id: string, readOnly: boolean, hold = false): Coder => ({
  id, name: id, looks: true, readOnly: () => readOnly,
  run(input) {
    starts.push({ agent: id, input });
    const signal = Promise.withResolvers<void>();
    release = () => {
      input.step({ said: JSON.stringify({
        findings: [{ text: "这里用了毫秒", path: file, line: 1 }], unchecked: ["没有实际调用接口"],
      }) });
      signal.resolve();
    };
    if (!hold) queueMicrotask(release);
    return { done: signal.promise, async stop() { signal.resolve(); return true; } };
  },
});

async function open(coders: Coder[]) {
  const hub = join(dir, "hub");
  hands = await openHands({ dir: hub, home: dir, now: Date.now, rules: () => ({}), coders: () => coders, isolate: async () => false });
  nodes = new Nodes({ dir: hub, devices: new Devices(hub, { now: Date.now }), hands, rules: () => ({}), used() {}, changed() {} });
  b = await bench({ packages: nodes.packages(), review: nodes });
  return b;
}

async function openRemote(coders: Coder[]) {
  const hub = join(dir, "hub"), far = join(dir, "far");
  mkdirSync(far);
  git("clone", "--no-hardlinks", "-q", repo, join(far, "repo"));
  writeFileSync(join(far, "repo", file), "远端未提交内容");
  const devices = new Devices(hub, { now: Date.now });
  hands = await openHands({ dir: hub, home: dir, now: Date.now, rules: () => ({}), coders: () => [], isolate: async () => false });
  nodes = new Nodes({ dir: hub, devices, hands, rules: () => ({}), used() {}, changed() {} });
  const lab = b = await bench({ packages: nodes.packages(), review: nodes });
  door = new Door({ get core() { return lab.core; }, devices, nodes, port: 0, agents: () => ({ agents: [] }), skew: () => 0,
    used() {}, seen() {}, press: { card() {}, cancel() {}, stop: async () => "" }, changed() {} });
  const token = devices.add("测试节点", "node").token;
  const id = devices.all().find(one => one.name === "测试节点")!.id;
  door.refresh();
  remote = await startNode({ hub: `http://127.0.0.1:${new URL(door.url!).port}`, token, dir: join(dir, "node"), home: far,
    coders: () => coders, isolate: async () => false, log() {} });
  await until(() => expect(nodes!.ready("测试节点")).toBe(true));
  const wire = (nodes as unknown as { hub: { request(id: string, method: string, params: unknown, timeout?: number): Promise<unknown> } }).hub;
  return { lab, wire, ask: { ...input(), target: { ...input().target, nodeId: id } } };
}

async function until(assert: () => unknown) {
  const end = Date.now() + 3500;
  for (;;) {
    try { assert(); return; }
    catch (error) { if (Date.now() >= end) throw error; await Bun.sleep(15); }
  }
}

test("只读新会话确实拿到 B 和父版，重复意图只交一份带版本的结果", async () => {
  const lab = await open([reviewer("author", true), reviewer("independent", true)]);
  const head = git("rev-parse", "HEAD"), status = git("status", "--porcelain");
  const ask = input();
  const first = lab.core.delivery!.openReview(ask);
  const same = lab.core.delivery!.openReview(ask);
  expect(first.deliveryId).toBe(same.deliveryId);
  expect(() => lab.core.delivery!.openReview({ ...ask, requirements: ["另一个要求"] })).toThrow();
  await until(() => {
    lab.core.tick();
    expect(lab.core.delivery!.get(first.deliveryId)).toMatchObject({
      phase: "done", oid: sha, result: { findings: [{ text: "这里用了毫秒", path: file, line: 1 }], unchecked: ["没有实际调用接口", "没有运行测试"] },
    });
  });
  expect(starts).toHaveLength(1);
  const [{ agent, input: started }] = starts;
  expect(agent).toBe("independent");
  expect(started.mode).toBe("look");
  expect(started.thread).toBeUndefined();
  expect(started.cwd).not.toBe(repo);
  expect(started.prompt).toContain(sha);
  expect(started.prompt).toContain("单位没定");
  expect(started.prompt).toContain("单位是毫秒");
  expect(started.prompt).not.toContain("单位是秒");
  expect(started.prompt).not.toContain("未提交内容");
  expect(started.prompt).not.toContain("作者说完全正确");
  expect(git("rev-parse", "HEAD")).toBe(head);
  expect(git("status", "--porcelain")).toBe(status);
  expect(readFileSync(join(repo, file), "utf8")).toBe("未提交内容");
  expect(lab.core.store.get<{ n: number }>("select count(*) n from inbox where key=?", `delivery:${first.deliveryId}:1`)?.n).toBe(1);
});

test("点名的执行者没有实际只读能力，不能换模型或启动可写任务", async () => {
  const lab = await open([reviewer("author", false), reviewer("independent", true)]);
  const handle = lab.core.delivery!.openReview({ ...input(), requestedAgent: "author" });
  await until(() => expect(lab.core.delivery!.get(handle.deliveryId)).toMatchObject({ phase: "failed" }));
  expect(starts).toHaveLength(0);
});

test("中枢重启后查原评审回执，原结果最多收一次", async () => {
  const lab = await open([reviewer("independent", true, true)]);
  const handle = lab.core.delivery!.openReview(input());
  await until(() => expect(starts).toHaveLength(1));
  await lab.reboot();
  release!();
  await until(() => {
    lab.core.tick();
    expect(lab.core.delivery!.get(handle.deliveryId)).toMatchObject({ phase: "done", oid: sha });
  });
  await lab.reboot();
  expect(starts).toHaveLength(1);
  expect(lab.core.store.get<{ n: number }>("select count(*) n from inbox where key=?", `delivery:${handle.deliveryId}:1`)?.n).toBe(1);
});

test("远端接到评审但启动回音丢了，中枢重启仍只收一次原结果", async () => {
  const { lab, wire, ask } = await openRemote([reviewer("independent", true, true)]);
  const request = wire.request.bind(wire);
  let dispatched = 0;
  wire.request = async (id, method, params, timeout) => {
    const result = await request(id, method, params, timeout);
    if (method === "core.deliveryJob") {
      dispatched++;
      throw new Error("测试丢弃启动回包");
    }
    return result;
  };
  const handle = lab.core.delivery!.openReview(ask);
  await until(() => expect(dispatched).toBe(1));
  await lab.reboot();
  release!();
  await until(() => {
    lab.core.tick();
    expect(lab.core.delivery!.get(handle.deliveryId)).toMatchObject({ phase: "done", oid: sha });
  });
  expect(dispatched).toBe(1);
  expect(starts).toHaveLength(1);
  expect(starts[0].input.prompt).not.toContain("远端未提交内容");
  expect(readFileSync(join(dir, "far/repo", file), "utf8")).toBe("远端未提交内容");
  expect(lab.core.store.get<{ n: number }>("select count(*) n from inbox where key=?", `delivery:${handle.deliveryId}:1`)?.n).toBe(1);
});

test("节点先收到停止，迟到的启动请求不会新开评审", async () => {
  const { lab, wire, ask } = await openRemote([reviewer("independent", true)]);
  const transport = Promise.withResolvers<void>(), request = wire.request.bind(wire);
  let stalled = false, delivered = false;
  wire.request = async (id, method, params, timeout) => {
    if (method !== "core.deliveryJob") return request(id, method, params, timeout);
    stalled = true;
    await transport.promise;
    const got = await request(id, method, params, timeout);
    delivered = true;
    return got;
  };
  const handle = lab.core.delivery!.openReview(ask);
  try {
    await until(() => expect(stalled).toBe(true));
    const job = lab.core.delivery!.get(handle.deliveryId)!.jobRef;
    expect((await lab.core.jobs.stopResult(Number(job.slice(1)))).confirmed).toBe(true);
  } finally { transport.resolve(); }
  await until(() => expect(delivered).toBe(true));
  expect(starts).toHaveLength(0);
  expect(lab.core.delivery!.get(handle.deliveryId)?.phase).toBe("stopped");
});

test("取证后远端新增禁止目录，启动时复查并拒绝", async () => {
  const { lab, wire, ask } = await openRemote([reviewer("independent", true)]);
  const request = wire.request.bind(wire);
  wire.request = (id, method, params, timeout) => {
    if (method === "core.deliveryJob") writeFileSync(join(dir, "node", "settings.json"), JSON.stringify({ files: { block: ["~/repo/docs"] } }));
    return request(id, method, params, timeout);
  };
  const handle = lab.core.delivery!.openReview(ask);
  await until(() => expect(lab.core.delivery!.get(handle.deliveryId)).toMatchObject({ phase: "failed", reason: expect.stringContaining("不让看") }));
  expect(starts).toHaveLength(0);
});
