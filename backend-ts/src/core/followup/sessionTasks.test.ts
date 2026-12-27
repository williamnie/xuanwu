import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { feedOf } from "../app/feed.ts";
import { bench, type Bench } from "../exam/bench.ts";
import type { ReviewTask } from "../packages/delivery/reviewTypes.ts";
import { inspectTarget } from "../packages/node/inspectTarget.ts";
import { readSubjects, writeSubject } from "../subjectRoutes.ts";

let lab: Bench | undefined, repo = "";
afterEach(() => { lab?.dispose(); lab = undefined; if (repo) rmSync(repo, { recursive: true, force: true }); repo = ""; });
const git = (...args: string[]) => {
  const got = Bun.spawnSync(["git", ...args], { cwd: repo, stderr: "pipe" });
  if (got.exitCode) throw new Error(got.stderr.toString());
  return got.stdout.toString().trim();
};
function commit(path: string, value: string) {
  writeFileSync(join(repo, path), value);
  git("add", "--", path);
  git("commit", "-qm", value);
  return git("rev-parse", "HEAD");
}
const sessionKey = `session:${"a".repeat(64)}`, owner = { actor: "phone:fixture", current: () => true };
async function open() {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "xw-session-task-")));
  git("init", "-qb", "main");
  git("config", "user.name", "Same Name");
  git("config", "user.email", "fixture@example.invalid");
  const base = commit("tracked.md", "A");
  const starts: ReviewTask[] = [];
  const proofs: Array<{ root: string; branch: string; before: string; oid: string; at: number }> = [];
  const b = lab = await bench(clock => ({
    packages: [{ id: "remote", actions: [], reviewTarget: async key => key === sessionKey ? { nodeId: "local", cwd: repo, authorAgent: "codex" } : undefined,
      reviewCommitEvidence: async key => key === sessionKey ? proofs : [] }],
    review: {
      inspectTarget: (value, signal) => inspectTarget(value, { home: repo, work: repo, rules: {}, now: () => clock.now(), log() {}, signal }),
      startReview: async task => { starts.push(task); return { link: task.link, state: "done", result: { findings: [], unchecked: [] } }; },
      reviewStatus: async link => ({ link, state: "unknown" }),
      stopReview: async link => ({ link, state: "stopped" }),
    },
  }));
  const get = (params: string) => readSubjects(b.core, "subjects", new URL("http://localhost/api/subjects?" + params), owner);
  const put = (body: object) => writeSubject(b.core, body, owner);
  const { version } = await (await get(`view=commits&key=${sessionKey}`)).json();
  const watch = { op: "watchNext", requestId: "watch-base", subjectKey: sessionKey, version, path: "tracked.md", baseSha: base, reportBy: b.clock.now() + 300_000 };
  return { b, base, put, get, watch, starts, proofs };
}

async function until(assert: () => void) {
  const end = Date.now() + 5000;
  for (;;) {
    try { assert(); return; }
    catch (error) { if (Date.now() >= end) throw error; await Bun.sleep(25); lab!.core.tick(); }
  }
}

test("等文件下一版跨重启，同名作者也要本人选，只评审选中的旧版", async () => {
  const { b, base, put, get, watch, starts } = await open();
  const response = await put(watch);
  expect(response.status).toBe(200);
  const { result } = await response.json();
  expect((await (await put(watch)).json()).result).toEqual(result);
  expect((await put({ ...watch, requestId: "bad-path-1", path: "../tracked.md" })).status).toBe(409);
  writeFileSync(join(repo, "tracked.md"), "只改工作区");
  commit("another.md", "没改目标文件");
  await b.pass(60);
  expect(starts).toHaveLength(0);
  const selected = commit("tracked.md", "B"), newer = commit("tracked.md", "C");
  await b.reboot(60);
  await until(() => expect(b.core.store.get("select known from todos where id=?", result.todoId)?.known).toContain("归属"));
  expect(starts).toHaveLength(0);
  const detail = await (await get(`view=sessionTask&key=todo:${result.todoId}`)).json();
  expect(detail.candidates.map((one: { oid: string }) => one.oid)).toEqual([selected, newer]);
  const pick = { op: "pickWatchCommit", subjectKey: `todo:${result.todoId}`, version: detail.version, requestId: "pick-older", sha: selected };
  const first = await put(pick);
  expect(first.status).toBe(200);
  expect((await put({ ...pick, sha: newer })).status).toBe(409);
  expect((await put(pick)).status).toBe(200);
  await until(() => expect(starts).toHaveLength(1));
  expect(starts[0]).toMatchObject({ oid: selected, files: [{ text: "B" }], before: [{ text: "A" }] });
  expect(starts[0].base).not.toBe(base);
  await b.reboot();
  expect(starts).toHaveLength(1);
}, 12_000);

test("到期先报告并结束本次等版，掉线后的新提交不能补启动", async () => {
  const { b, put, watch, starts } = await open();
  const { result } = await (await put(watch)).json();
  b.core.close();
  commit("tracked.md", "关机才出现的版本");
  await b.reboot(360);
  expect(b.core.store.get("select state,reported_at from todos where id=?", result.todoId)).toMatchObject({ state: "done", reported_at: b.clock.now() });
  expect(b.core.store.all("select * from conversation where channel='承诺报告'")).toHaveLength(1);
  expect(starts).toHaveLength(0);
});

test("原会话有完整提交依据时只自动评最早那一版", async () => {
  const { b, base, put, watch, starts, proofs } = await open();
  expect((await put(watch)).status).toBe(200);
  await b.pass(1);
  const first = commit("tracked.md", "B");
  proofs.push({ root: repo, branch: "refs/heads/main", before: base, oid: first, at: b.clock.now() });
  const later = commit("tracked.md", "C");
  proofs.push({ root: repo, branch: "refs/heads/main", before: first, oid: later, at: b.clock.now() });
  await b.pass(60);
  await until(() => expect(starts).toHaveLength(1));
  expect(starts[0].oid).toBe(first);
  await b.reboot();
  expect(starts).toHaveLength(1);
}, 12_000);

test("明确等两版时在同一待办顺序核对，重启后也不看第三版", async () => {
  const { b, base, put, watch, starts, proofs } = await open();
  const request = { ...watch, count: 2 };
  const response = await put(request);
  expect(response.status).toBe(200);
  const { result } = await response.json();
  expect((await put({ ...request, count: 3 })).status).toBe(409);
  await b.pass(1);
  let parent = base;
  const versions = ["B", "C", "D"].map(text => {
    const oid = commit("tracked.md", text);
    proofs.push({ root: repo, branch: "refs/heads/main", before: parent, oid, at: b.clock.now() });
    parent = oid;
    return oid;
  });
  await b.pass(60);
  await until(() => expect(starts.map(one => one.oid)).toEqual(versions.slice(0, 1)));
  await b.reboot(3);
  await until(() => expect(starts.map(one => one.oid)).toEqual(versions.slice(0, 2)));
  await until(() => expect(b.core.store.get("select state from todos where id=?", result.todoId)?.state).toBe("done"));
  await b.pass(300);
  expect(starts.map(one => one.oid)).toEqual(versions.slice(0, 2));
}, 12_000);

test("等版选择卡可稍后，原地补查不改变版本或提前弹回", async () => {
  const { b, put, watch, starts } = await open();
  const { result } = await (await put(watch)).json();
  commit("tracked.md", "B");
  await b.pass(60);
  const card = () => feedOf(b.core, 0).items.find(one => one.type === "card" && one.card.intent === "watch_pick");
  await until(() => expect(card()).toBeDefined());
  const before = card()!;
  const pick = b.core.snoozes.options(before.id)?.decision;
  expect(pick?.subjectKey).toBe(`todo:${result.todoId}:pickCommit`);
  expect(pick?.expiresAt).toBe(watch.reportBy);
  b.core.snoozes.change(pick!.subjectKey, pick!.version, b.clock.now() + 90_000);
  expect(card()).toBeUndefined();
  await b.pass(61);
  await until(() => expect(b.core.sessionTasks!.read(`todo:${result.todoId}`)!.nextAt).toBeGreaterThan(b.clock.now()));
  expect(card()).toBeUndefined();
  expect(feedOf(b.core, 0).status.waiting).toBe(0);
  await b.pass(30);
  expect(card()?.id).not.toBe(before.id);
  expect(feedOf(b.core, 0).status.waiting).toBe(1);
  expect(starts).toHaveLength(0);
}, 12_000);
