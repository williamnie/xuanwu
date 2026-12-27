import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Devices } from "../../app/devices.ts";
import { Door } from "../../app/door.ts";
import { bench } from "../../exam/bench.ts";
import { openHands } from "./hands.ts";
import { startNode } from "./node.ts";
import { Nodes } from "./nodes.ts";

let dir: string, repo: string, b: string, c: string;
const git = (...args: string[]) => {
  const run = Bun.spawnSync(["git", ...args], { cwd: repo, stderr: "pipe" });
  if (run.exitCode) throw new Error(run.stderr.toString());
  return run.stdout.toString().trim();
};
const ask = { v: 1, probeId: "probe-1", nodeId: "local", cwd: "~/project", block: [] } as const;
const candidate = () => ({ ...ask, kind: "candidate" as const, oid: b.slice(0, 12), paths: ["docs/[unit].md"], block: [] });
const makeHands = () => openHands({
  dir: join(dir, "hub"), home: dir, rules: () => ({}), coders: () => [],
  now: () => 123, isolate: async () => false,
});
const log = () => undefined;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "xuanwu-inspect-")));
  repo = join(dir, "project");
  mkdirSync(join(repo, "docs"), { recursive: true });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  const path = join(repo, "docs/[unit].md");
  for (const [value, title] of [["未定", "A"], ["毫秒", "B"], ["秒", "C"]]) {
    writeFileSync(path, value + "\n");
    git("add", "--", "docs");
    git("commit", "-qm", title);
    if (title === "B") b = git("rev-parse", "HEAD");
  }
  c = git("rev-parse", "HEAD");
  writeFileSync(path, "还没提交\n");
  writeFileSync(join(repo, "new.txt"), "未跟踪");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("查 B 的完整内容与对象号，工作区和索引仍是原样", async () => {
  const hands = await makeHands();
  const index = readFileSync(join(repo, ".git/index"));
  const status = git("status", "--porcelain");
  const got = await hands.inspectTarget(candidate(), log);
  expect(got).toMatchObject({
    ok: true, kind: "candidate", probeId: ask.probeId, observedAt: 123,
    facts: { root: repo, oid: b, head: c, branch: "refs/heads/main", files: [
      { path: "docs/[unit].md", mode: "100644", blob: git("rev-parse", b + ":docs/[unit].md"), text: "毫秒\n" },
    ] },
  });
  expect(readFileSync(join(repo, ".git/index"))).toEqual(index);
  expect(git("status", "--porcelain")).toBe(status);
  expect(readFileSync(join(repo, "docs/[unit].md"), "utf8")).toBe("还没提交\n");
  expect(readFileSync(join(repo, "new.txt"), "utf8")).toBe("未跟踪");

  const listed = await hands.inspectTarget({ ...ask, block: [], kind: "local", paths: ["docs/[unit].md"] }, log);
  expect(listed).toMatchObject({ ok: true, facts: { recent: [{ oid: c, subject: "C" }, { oid: b, subject: "B" }, { subject: "A" }] } });
});

test("拒绝越界、模糊参数和缺材料，不返回部分成功", async () => {
  const hands = await makeHands();
  mkdirSync(join(dir, "blocked"));
  symlinkSync(join(dir, "blocked"), join(repo, "shortcut"));
  const requests = [
    [{ cwd: "~/project/shortcut", block: ["~/blocked"] }, "denied"],
    [{ block: ["~/project/.git"] }, "denied"],
    [{ paths: ["../new.txt"] }, "denied"],
    [{ oid: "HEAD" }, "denied"],
    [{ paths: ["docs/[unit].md", "new.txt"] }, "missingObject"],
    [{ oid: "f".repeat(40) }, "missingObject"],
    [{ cwd: "~/blocked" }, "notGit"],
    [{ includeDirty: true }, "denied"],
  ] as const;
  for (const [patch, reason] of requests) {
    const result = await hands.inspectTarget({ ...candidate(), ...patch }, log);
    expect(result).toMatchObject({ ok: false, reason });
    expect(result).not.toHaveProperty("facts");
  }
});

test("坏掉的对象不会回退到当前文件", async () => {
  const blob = git("rev-parse", b + ":docs/[unit].md");
  rmSync(join(repo, ".git/objects", blob.slice(0, 2), blob.slice(2)));
  expect(await (await makeHands()).inspectTarget(candidate(), log)).toMatchObject({ ok: false, reason: "missingObject" });
  expect(existsSync(join(repo, "docs/[unit].md"))).toBe(true);
});

test("部分克隆或承诺对象不能给交付盖完整证据章", async () => {
  const hands = await makeHands();
  git("config", "remote.fixture.promisor", "true");
  expect(await hands.inspectTarget(candidate(), log)).toMatchObject({ ok: false, reason: "unsupported" });
  git("config", "--unset", "remote.fixture.promisor");
  writeFileSync(join(repo, ".git/objects/pack/pack-fixture.promisor"), "");
  expect(await hands.inspectTarget(candidate(), log)).toMatchObject({ ok: false, reason: "unsupported" });
});

test("下一版从完整基线逐页按顺序核实路径，近期列表之外的提交也看得到", async () => {
  const base = git("rev-parse", b + "^");
  for (let i = 0; i < 25; i++) {
    writeFileSync(join(repo, "elsewhere"), String(i));
    git("add", "--", "elsewhere");
    git("commit", "-qm", `别的文件 ${i}`);
  }
  git("add", "--", "docs");
  git("commit", "-qm", "最后一次这个文件的改动");
  const tip = git("rev-parse", "HEAD");
  const hands = await makeHands(), scope = ["docs/[unit].md"];
  const first = { ...ask, block: [], kind: "local", paths: scope, history: { base } };
  const got = await hands.inspectTarget(first, log);
  expect(got).toMatchObject({ ok: true, facts: { history: { base, tip, next: 25, commits: [{ oid: b, parent: base }, { oid: c, parent: b }] } } });
  const page = { ...first, history: { base, tip, offset: 25 } };
  expect(await hands.inspectTarget(page, log)).toMatchObject({ ok: true, facts: { history: { base, tip, next: null, commits: [{ oid: tip, change: "M" }] } } });
  expect(await hands.inspectTarget({ ...first, history: { base: base.slice(0, 12) } }, log)).toMatchObject({ ok: false, reason: "denied" });
  expect(await hands.inspectTarget({ ...first, paths: ["../elsewhere"] }, log)).toMatchObject({ ok: false, reason: "denied" });
  git("update-ref", "refs/heads/main", c, tip);
  expect(await hands.inspectTarget(page, log)).toMatchObject({ ok: false, reason: "changed" });
});

test("模拟节点从自己的目录读取 B，使用配对设备号与独立文件规则", async () => {
  const hands = await makeHands(), devices = new Devices(join(dir, "hub"), { now: Date.now });
  const nodes = new Nodes({ dir: join(dir, "hub"), devices, hands, rules: () => ({}), used() {}, changed() {} });
  const workspace = await bench({ packages: nodes.packages() });
  const door = new Door({ core: workspace.core, devices, nodes, port: 0, agents: () => ({ agents: [] }), skew: () => 0, used() {}, seen() {}, press: { card() {}, cancel() {}, stop: async () => "" }, changed() {} });
  const token = devices.add("测试节点", "node").token;
  const device = devices.all().find(one => one.name === "测试节点")!;
  door.refresh();
  let node: Awaited<ReturnType<typeof startNode>> | undefined;
  try {
    node = await startNode({ hub: `http://127.0.0.1:${new URL(door.url!).port}`, token, dir: join(dir, "node"), home: repo, coders: () => [], isolate: async () => false });
    const end = Date.now() + 4000;
    while (!nodes.ready("测试节点") && Date.now() < end) await Bun.sleep(15);
    const request = { ...candidate(), nodeId: device.id, cwd: "~" };
    expect(await nodes.inspectTarget(request)).toMatchObject({
      ok: true, nodeId: device.id, facts: { root: repo, oid: b, files: [{ text: "毫秒\n" }] },
    });
    writeFileSync(join(dir, "node", "settings.json"), JSON.stringify({ files: { block: ["~/docs"] } }));
    expect(await nodes.inspectTarget(request)).toMatchObject({ ok: false, reason: "denied" });
  } finally {
    await node?.stop();
    door.close();
    nodes.close();
    workspace.dispose();
  }
});
