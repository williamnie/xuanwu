import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Devices } from "../../app/devices.ts";
import type { Coder } from "../code.ts";
import type { ReviewTask } from "../delivery/reviewTypes.ts";
import { openHands, type Hands } from "./hands.ts";
import { Nodes } from "./nodes.ts";
import { startBoundReview } from "./boundReview.ts";
import { isReviewReceipt, isReviewStart, reviewStart } from "./deliveryReviewWire.ts";

let home: string, repo: string, base: string, oid: string, hands: Hands, nodes: Nodes;
const started: Parameters<Coder["run"]>[0][] = [];
const git = (...args: string[]) => {
  const result = Bun.spawnSync(["git", ...args], { cwd: repo, stderr: "pipe" });
  if (result.exitCode) throw Error(result.stderr.toString());
  return result.stdout.toString().trim();
};
const commit = (path: string, body: string) => {
  writeFileSync(join(repo, path), body);
  git("add", "--", path);
  git("commit", "-qm", "fixture");
  return git("rev-parse", "HEAD");
};
const task = (nodeId = "local"): ReviewTask => ({
  link: { deliveryId: "review1", attemptId: "reviewAttempt", nodeId, rev: 1, jobRef: "J3" }, candidateId: "candidate",
  repository: { root: repo, commonDir: git("rev-parse", "--path-format=absolute", "--git-common-dir"),
    gitDir: git("rev-parse", "--absolute-git-dir"), objectFormat: "sha1" },
  cwd: repo, oid, base, requirements: ["单位换成秒"], scope: [], files: [], before: [],
  authorAgent: "claude", requestedAgent: "codex", deep: { series: "change1", goal: "修复时间转换" },
});
beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "deep-wire-")));
  repo = join(home, "repo");
  mkdirSync(repo);
  git("init", "-qb", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  base = commit("units", "before-material");
  oid = commit("units", "after-material");
  started.length = 0;
  const coder: Coder = { id: "codex", name: "Codex", strictResume: true, readOnly: () => true, run(input) {
    started.push(input);
    input.step({ thread: input.thread ?? "fresh-review-thread" });
    input.step({ said: JSON.stringify({ findings: [], unchecked: [] }) });
    return { done: Promise.resolve(), async stop() { return true; } };
  } };
  const dir = join(home, "hub");
  hands = await openHands({ dir, home, now: Date.now, rules: () => ({}), coders: () => [coder], isolate: async () => false });
  nodes = new Nodes({ dir, devices: new Devices(dir, { now: Date.now }), hands, rules: () => ({}), used() {}, changed() {} });
});
afterEach(() => {
  nodes.close();
  hands.closeReviews();
  rmSync(home, { recursive: true, force: true });
});

test("受管独立评审只传版本和目标，旧评审的材料协议仍须限定文件", () => {
  const message = reviewStart(task(), []);
  expect(isReviewStart(message)).toBe(true);
  expect(isReviewStart({ ...message, deep: undefined })).toBe(false);
  expect(isReviewStart({ ...message, requestedAgent: "agy" })).toBe(false);
  expect(isReviewStart({ ...message, scope: ["units"] })).toBe(false);
  expect(isReviewStart({ ...message, deep: { ...message.deep, previous: "old" } })).toBe(false);
  expect(isReviewStart({ ...message, deep: { ...message.deep, previousOid: oid } })).toBe(false);
  expect(isReviewStart({ ...message, deep: { ...message.deep, previous: "old", previousOid: oid } })).toBe(true);
  expect(isReviewStart({ ...message, files: [{ path: "units", mode: "100644", blob: base }] })).toBe(false);
  expect(isReviewStart({ ...message, deep: { series: "s", goal: "核对", thread: "forged" } })).toBe(false);
  const finding = { text: "单位不符", line: 1, path: "units", severity: "blocking", confidence: "confirmed" };
  const receipt = { link: message.link, state: "done", result: { findings: [finding], unchecked: ["没有运行测试"] } };
  expect(isReviewReceipt(receipt, message.link)).toBe(true);
  const plain = (text: string) => ({ ...receipt, result: { findings: [], unchecked: ["没有运行测试"], text } });
  expect(isReviewReceipt(plain("没有发现影响上线的问题。"), message.link)).toBe(true);
  for (const text of ["", "  ", "字".repeat(16001)]) expect(isReviewReceipt(plain(text), message.link)).toBe(false);
  expect(isReviewReceipt(plain("有问题"), { ...message.link, nodeId: "wrong" })).toBe(false);
  expect(isReviewReceipt(receipt, { ...message.link, attemptId: "wrong" })).toBe(false);
});

for (const tree of [false, true]) test(`独立评审固定本地${tree ? "工作树" : "仓库"}的基线和目标，不切换分支或读取脏文件做材料`, async () => {
  if (tree) {
    const target = join(home, "linked");
    git("worktree", "add", "-q", "-b", "linked", target, oid);
    repo = target;
  }
  const head = commit("units", "newer-version");
  writeFileSync(join(repo, "units"), "uncommitted-material");
  const review = task();
  expect((await nodes.startReview(review)).state).toBe("running");
  expect(started).toHaveLength(1);
  expect(started[0]).toMatchObject({ cwd: repo, mode: "look" });
  for (const value of [oid, base, "只读"]) expect(started[0].prompt).toContain(value);
  expect(started[0].prompt).not.toMatch(/\$deep-review|SKILL\.md/i);
  expect(started[0].prompt).not.toMatch(/before-material|after-material|uncommitted-material|newer-version/);
  expect(git("rev-parse", "HEAD")).toBe(head);
  expect(git("status", "--porcelain")).toContain("M units");
});

test("没有比较基线只允许仓库的根提交，核对 32 个以上文件不因提示截断", async () => {
  const review = task();
  expect((await nodes.startReview({ ...review, base: undefined, oid: base })).state).toBe("running");
  for (let i = 0; i < 40; i++) writeFileSync(join(repo, "units-" + i), "fixture");
  git("add", ".");
  git("commit", "-qm", "forty files");
  const another = { ...review, oid: git("rev-parse", "HEAD"), deep: { ...review.deep!, series: "change2" },
    link: { ...review.link, jobRef: "J4", deliveryId: "review2", attemptId: "second" } };
  const withSecret = { ...another, oid: commit("z-private.pem", "fixture") };
  expect(await nodes.startReview(withSecret)).toMatchObject({ state: "failed", reason: "这个位置或文件不让看" });
  expect((await nodes.startReview(another)).state).toBe("running");
  expect(started).toHaveLength(2);
});

test("执行机检查两个提交、仓库身份和双方的文件限制，拒绝未列在提示里的敏感文件", async () => {
  const review = task();
  const start = (input: ReviewTask, block: string[] = [], local: string[] = []) =>
    hands.startReview(reviewStart(input, block), () => undefined, () => ({ block: local }));
  for (const changed of [{ oid: "a".repeat(40) }, { base: "b".repeat(40) }, { base: undefined },
    { repository: { ...review.repository, commonDir: join(repo, "other") } },
    { repository: { ...review.repository, gitDir: join(repo, "other") } }]) {
    expect((await start({ ...review, ...changed })).state).toBe("failed");
  }
  expect((await start(review, [join(repo, "units")])).state).toBe("failed");
  expect((await start(review, [], [join(repo, "units")])).state).toBe("failed");
  expect((await start(review, [], [join(repo, "private-directory")])).state).toBe("failed");
  expect(await start({ ...review, oid: commit(".env", "sample") })).toMatchObject({ state: "failed", reason: "这个位置或文件不让看" });
  const sensitive = commit("config.txt", "-----BEGIN " + "PRIVATE KEY-----\nfixture");
  expect((await start({ ...review, base: git("rev-parse", "HEAD~1"), oid: sensitive })).state).toBe("failed");
  expect((await start({ ...review, base: sensitive, oid: commit("config.txt", "removed") })).state).toBe("failed");
  expect(started).toHaveLength(0);
});

test("远端没有声明受管评审能力时不允许回落为全文材料评审；新节点接到固定的短请求", async () => {
  const nodeId = "simulated-linux", review = task(nodeId);
  const captured: unknown[] = [];
  const about = hands.about();
  const mock = nodes as unknown as {
    online(): boolean; all(): { id: string; name: string }[];
    connections: Map<string, symbol>; abouts: Map<string, ReturnType<Hands["about"]>>;
    hub: { request(node: string, method: string, args: unknown): Promise<unknown> };
  };
  mock.connections.set(nodeId, Symbol());
  mock.online = () => true;
  mock.all = () => [{ id: nodeId, name: "linux" }];
  mock.abouts.set(nodeId, { ...about, delivery: { v: 1, inspect: ["candidate"], attemptReceipts: true, readOnly: ["codex"] } });
  mock.hub.request = async (_: string, _method: string, args: unknown) => { captured.push(args); return { link: review.link, state: "running" }; };
  const unavailable = await nodes.startReview(review);
  expect(unavailable.state).toBe("failed");
  expect(captured).toEqual([]);
  mock.abouts.set(nodeId, { ...about, delivery: { ...about.delivery!, readOnly: ["claude"] } });
  expect((await nodes.startReview(review)).state).toBe("failed");
  expect(captured).toEqual([]);
  mock.abouts.set(nodeId, about);
  expect((await nodes.startReview(review)).state).toBe("running");
  expect(captured).toMatchObject([{ oid, base, requestedAgent: "codex", files: [], before: [], deep: { series: "change1" } }]);
});

test("夹杂他人提交只把本单认领文件交给定位校验；不能伪造路径、认领基线或区间之外的提交", async () => {
  const first = oid;
  commit("unrelated.txt", "别人的改动");
  oid = commit("fix.txt", "本单补做");
  const other = commit("outside.txt", "目标之后");
  const input = task();
  const message = reviewStart({ ...input, deep: { ...input.deep!, own: [first, oid] } }, []);
  expect(isReviewStart(message)).toBe(true);
  expect(isReviewStart({ ...message, deepPaths: ["unrelated.txt"] })).toBe(false);
  for (const own of [[], [first], [oid, oid], ["short", oid], [oid, ...Array.from({ length: 200 }, (_, n) => String(n).padStart(40, "0"))]]) {
    expect(isReviewStart({ ...message, deep: { ...message.deep, own } })).toBe(false);
  }
  const seen: ReviewTask[] = [];
  const submit = (own: string[]) => startBoundReview({ ...message, deep: { ...message.deep!, own } },
    () => { throw Error("不能走材料路径"); },
    job => { seen.push(job); return { link: job.link, state: "running" }; },
    { home, work: join(home, "hub/work"), rules: () => ({}), log() {} });
  for (const sha of [base, other, "f".repeat(40)]) {
    expect((await submit([sha, oid])).state).toBe("failed");
  }
  expect(seen).toEqual([]);
  expect((await submit([first, oid])).state).toBe("running");
  expect(seen[0].deepPaths?.slice().sort()).toEqual(["fix.txt", "units"]);
});

test("未认领的文件也必须经过完整范围的私钥检查", async () => {
  commit("unrelated.txt", "-----BEGIN " + "PRIVATE KEY-----\nfixture");
  oid = commit("fix.txt", "本单修复");
  const input = task();
  expect(await nodes.startReview({ ...input, deep: { ...input.deep!, own: [oid] } }))
    .toMatchObject({ state: "failed", reason: "这个位置或文件不让看" });
  expect(started).toHaveLength(0);
});

test("本机明确接回已核实的历史评审，不接受网络指定会话或跨仓、跨单、可写、冒名的历史", async () => {
  const thread = "01a2cba0-bf49-7000-8000-000000000001";
  const folder = join(home, ".codex", "sessions", "2026", "12", "31");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "rollout-2026-12-31T18-24-01-" + thread + ".jsonl");
  const origin = { issue: 46, thread };
  const t = task();
  t.localReviewer = origin;
  const wire = reviewStart(t, []);
  expect(JSON.stringify(wire)).not.toContain(thread);
  expect(isReviewStart({ ...wire, localReviewer: origin })).toBe(false);
  let n = 0;
  for (const problem of ["warehouse", "identity", "write", "issue", "version", "unfinished", "writer", "ok"]) {
    const lines = [
      { type: "session_meta", payload: { id: problem === "identity" ? "other" : thread, cwd: problem === "warehouse" ? home : repo, originator: "xuanwu" } },
      { type: "event_msg", payload: { type: "task_started", turn_id: "turn" } },
      { type: "turn_context", payload: { turn_id: "turn", cwd: repo, approval_policy: "never", sandbox_policy: { type: problem === "write" ? "workspace-write" : "read-only" } } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text:
        `请只读 review 一下「Issue #${problem === "issue" ? 460 : 46} 改动」的改动（${base}..${problem === "version" ? base : oid}），直接说说你的意见。` }] } },
      { type: "event_msg", payload: { type: "task_complete", turn_id: "turn" } },
    ];
    if (problem === "unfinished") lines.pop();
    writeFileSync(file, lines.map(l => JSON.stringify(l)).join("\n") + "\n");
    const input = { ...t, link: { ...t.link, attemptId: "test" + n++ }, deep: { ...t.deep!, authorThread: problem === "writer" ? thread : "writer" } };
    const result = await nodes.startReview(input);
    if (problem !== "ok") {
      expect(result.state).toBe("failed");
      expect(started).toHaveLength(0);
    } else {
      expect(result.state).toBe("running");
      expect(started[0]).toMatchObject({ mode: "look", thread, requireExistingSession: true });
    }
  }
});
