import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Devices } from "../../app/devices.ts";
import type { Coder } from "../code.ts";
import type { ReviewTask } from "../delivery/reviewTypes.ts";
import { openHands, type Hands } from "./hands.ts";
import { Nodes } from "./nodes.ts";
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
    input.step({ thread: "fresh-review-thread" });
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
  expect(isReviewStart({ ...message, files: [{ path: "units", mode: "100644", blob: base }] })).toBe(false);
  expect(isReviewStart({ ...message, deep: { series: "s", goal: "核对", thread: "forged" } })).toBe(false);
  const finding = { text: "单位不符", line: 1, path: "units", severity: "blocking", confidence: "confirmed" };
  const receipt = { link: message.link, state: "done", result: { findings: [finding], unchecked: ["没有运行测试"] } };
  expect(isReviewReceipt(receipt, message.link)).toBe(true);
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
  for (const value of [oid, base, "$deep-review"]) expect(started[0].prompt).toContain(value);
  expect(started[0].prompt).not.toMatch(/before-material|after-material|uncommitted-material|newer-version/);
  expect(git("rev-parse", "HEAD")).toBe(head);
  expect(git("status", "--porcelain")).toContain("M units");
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
  expect((await start({ ...review, oid: commit(".env", "sample"), scope: ["units"] })).state).toBe("failed");
  expect(started).toHaveLength(0);
});

test("远端没有声明受管评审能力时不允许回落为全文材料评审；新节点接到固定的短请求", async () => {
  const nodeId = "simulated-linux", review = task(nodeId);
  const captured: unknown[] = [];
  const about = hands.about();
  const mock = nodes as any;
  mock.online = () => true;
  mock.all = () => [{ id: nodeId, name: "linux" }];
  mock.abouts.set(nodeId, { ...about, delivery: { v: 1, attemptReceipts: true, readOnly: ["codex"] } });
  mock.hub.request = async (_: string, _method: string, args: unknown) => { captured.push(args); return { link: review.link, state: "running" }; };
  const unavailable = await nodes.startReview(review);
  expect(unavailable.state).toBe("failed");
  expect(captured).toEqual([]);
  mock.abouts.set(nodeId, about);
  expect((await nodes.startReview(review)).state).toBe("running");
  expect(captured).toMatchObject([{ oid, base, requestedAgent: "codex", files: [], before: [], deep: { series: "change1" } }]);
});
