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
import { remotePackage } from "../remote/remote.ts";

type Start = Parameters<Coder["run"]>[0];
let dir: string, repo: string, sha: string, b: Bench | undefined, nodes: Nodes | undefined;
let hands: Awaited<ReturnType<typeof openHands>> | undefined;
let door: Door | undefined, remote: Awaited<ReturnType<typeof startNode>> | undefined;
let starts: Array<{ agent: string; input: Start; snapshot?: string }>;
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

const snapshot = (input: Start) => {
  try { return readFileSync(join(input.cwd, "review.txt"), "utf8"); } catch { return ""; }
};
const reviewer = (id: string, readOnly: boolean, hold = false): Coder => ({
  id, name: id, looks: true, readOnly: () => readOnly,
  run(input) {
    starts.push({ agent: id, input, snapshot: snapshot(input) });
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
  expect(started.prompt).not.toMatch(/JSON|findings|unchecked|单位没定|单位是毫秒/);
  expect(starts[0].snapshot).toContain("单位没定");
  expect(starts[0].snapshot).not.toMatch(/未提交内容|单位是秒/);
  expect(snapshot(started)).toBe("");
  expect(starts[0].snapshot).toContain("单位是毫秒");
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

test("配对设备从已核实的会话选 B，重放只认原请求且三端读取同一评审", async () => {
  const labDir = join(dir, "api"), devices = new Devices(labDir, { now: Date.now });
  hands = await openHands({ dir: labDir, home: dir, now: Date.now, rules: () => ({}), coders: () => [reviewer("independent", true)], isolate: async () => false });
  nodes = new Nodes({ dir: labDir, devices, hands, rules: () => ({}), used() {}, changed() {} });
  const packageOf = remotePackage({ dir: join(labDir, "remote"), now: Date.now, sites: () => [{ id: "local", name: "本机",
    async ask(ask) {
      if (ask.do === "list") return [{ agent: "codex", id: "own-1", cwd: repo, project: "示例项目", branch: "main", host: "fixture",
        title: "导出文档", said: "作者说完全正确", promptAt: Date.now(), stopAt: 0, ended: false }];
      if (ask.do === "read") return [{ user: "检查导出", assistant: "作者说完全正确", at: Date.now() }];
      return null;
    },
  }] });
  const lab = b = await bench({ packages: [...nodes.packages(), packageOf], review: nodes });
  door = new Door({ core: lab.core, devices, nodes, port: 0, agents: () => ({ agents: [] }), skew: () => 0, used() {}, seen() {},
    press: { card() {}, cancel() {}, stop: async () => "" }, changed() {} });
  const phone = devices.add("测试手机", "phone").token, pet = devices.add("测试桌宠", "pet").token;
  const node = devices.add("不能当主人", "node").token;
  door.refresh();
  const call = (token: string, suffix: string, payload?: unknown) => {
    const body = payload === undefined ? undefined : JSON.stringify(payload);
    const url = `http://127.0.0.1:${new URL(door!.url!).port}/api/app/${suffix}`;
    return fetch(url, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`,
      ...(body ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } : {}) }, body });
  };
  const list = await (await call(phone, "agent-sessions")).json() as { sessions: Array<{ subject_key: string }> };
  const key = list.sessions[0].subject_key;
  expect(key).toMatch(/^session:/);
  const commits = await (await call(phone, `subjects?key=${encodeURIComponent(key)}&view=commits`)).json() as { version: string; commits: Array<{ sha: string }> };
  expect(commits.commits.map(one => one.sha)).toContain(sha);
  const request = { subjectKey: key, version: commits.version, requestId: "test-review-42", op: "review",
    sha, requirements: ["时间要用秒"] };
  expect((await call(phone, "subject", { ...request, cwd: "~/elsewhere" })).status).toBe(400);
  expect((await call(node, "subject", request)).status).toBe(404);
  const receipts = await Promise.all([call(phone, "subject", request), call(phone, "subject", request),
    call(pet, "subject", { ...request, requestId: "test-review-43" })]);
  expect(receipts.map(one => one.status)).toEqual([200, 200, 200]);
  const rows = await Promise.all(receipts.map(one => one.json() as Promise<{ result: { deliveryId: string }; state: string }>));
  expect(rows.map(one => one.state)).toEqual(["applied", "applied", "applied"]);
  expect(new Set(rows.map(one => one.result.deliveryId)).size).toBe(1);
  const delivery = rows[0].result.deliveryId;
  await until(() => {
    lab.core.tick();
    expect(lab.core.delivery!.get(delivery)?.phase).toBe("done");
  });
  expect((await call(phone, "subject", { ...request, requirements: ["另一个要求"] })).status).toBe(409);
  expect((await call(pet, "subject-receipt?requestId=test-review-42")).status).toBe(404);
  const detail = () => `subjects?key=delivery:${delivery}`;
  const phoneDetail = await (await call(phone, detail())).json();
  expect(await (await call(pet, detail())).json()).toEqual(phoneDetail);
  expect(phoneDetail).toMatchObject({ row: { subjectKey: `delivery:${delivery}`, next: null, pending: [], result: { oid: sha, findings: [{ path: file, line: 1 }] } } });
  const phoneFeed = await (await call(phone, "feed")).json();
  expect(await (await call(pet, "feed")).json()).toEqual(phoneFeed);
  expect(phoneFeed).toMatchObject({ status: { waiting: 0, running: 0 }, items: expect.arrayContaining([
    expect.objectContaining({ card: expect.objectContaining({ kind: "delivered", headline: `看完了 · ${sha.slice(0, 12)}`, evidence: [{ label: `${file}:1`, text: "这里用了毫秒" }] }) }),
  ]) });
  expect(starts).toHaveLength(1);
});

test("选版未填路径时取实际变更，新增与删除各自标出所在的一版", async () => {
  const added = "docs/next.md";
  writeFileSync(join(repo, added), "这次新加的说明");
  rmSync(join(repo, file));
  git("add", "--", file, added);
  git("commit", "-qm", "新增并删除");
  const picked = git("rev-parse", "HEAD");
  const fake = reviewer("independent", true);
  fake.run = (job) => {
    starts.push({ agent: "independent", input: job, snapshot: snapshot(job) });
    job.step({ said: JSON.stringify({ findings: [
      { text: "删除了原先的说明", path: file, side: "base", line: 1 },
      { text: "新文件的解释太短", path: added, line: 1 },
    ], unchecked: [] }) });
    return { done: Promise.resolve(), stop: async () => true };
  };
  const lab = await open([fake]);
  const handle = lab.core.delivery!.openReview({ ...input(), oid: picked, paths: [] });
  await until(() => {
    lab.core.tick();
    expect(lab.core.delivery!.get(handle.deliveryId)).toMatchObject({
      phase: "done", oid: picked, paths: [file, added],
      result: { findings: [{ path: file, side: "base", line: 1 }, { path: added, line: 1 }] },
    });
  });
  expect(starts).toHaveLength(1);
  expect(starts[0].snapshot).toContain("这次新加的说明");
  expect(starts[0].snapshot).toContain("单位是秒");
  expect(starts[0].input.prompt).not.toContain("未提交内容");
});

test("老评审还在进行时，新产生的一百条历史记录不能把它从事项里挤掉", async () => {
  const lab = await open([reviewer("other", true, true)]);
  const { deliveryId } = lab.core.delivery!.openReview(input());
  await until(() => { lab.core.tick(); expect(lab.core.delivery!.get(deliveryId)?.phase).toBe("running"); });
  const now = lab.clock.now() + 1;
  lab.core.store.tx(() => {
    for (let i = 1; i <= 100; i++) lab.core.store.run(`insert into deliveries
      (delivery_id,source_key,request_json,rev,version,phase,attempt_id,job_id,created_at,updated_at,kind)
      values (?,?,?,1,1,'done',?,?,?,?, 'review')`,
      "review-" + i, "chat:" + i + ":new", JSON.stringify(input()), "attempt-" + i, 1000 + i, now, now);
  });
  try {
    expect(lab.core.delivery!.list().find(one => one.deliveryId === deliveryId)?.phase).toBe("running");
  } finally { release?.(); }
});

test("手动评审的普通回话直接交给主脑和任务历史，不编造没有发现", async () => {
  const opinion = "导出时间单位写错了，应当用秒。";
  const fake = reviewer("independent", true);
  fake.run = job => {
    job.step({ said: opinion });
    return { done: Promise.resolve(), stop: async () => true };
  };
  const lab = await open([fake]);
  const { deliveryId } = lab.core.delivery!.openReview(input());
  await until(() => { lab.core.tick(); expect(lab.core.delivery!.get(deliveryId)?.phase).toBe("done"); });
  const mail = lab.core.store.get("select body from inbox where key=?", "delivery:" + deliveryId + ":1");
  expect(mail?.body).toContain(opinion);
  expect(mail?.body).not.toContain("发现：没有");
  expect(lab.core.store.get("select result from jobs where id=1")?.result).toBe(opinion);
});
