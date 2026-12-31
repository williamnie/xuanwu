import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { codePackage, type Coder } from "../code.ts";
import type { ReviewTask } from "../delivery/reviewTypes.ts";
import { openReviewRunner } from "./reviewRunner.ts";

let home: string, root: string, work: string, base: string, first: string, second: string;
let runner: ReturnType<typeof openReviewRunner>;
type Run = Parameters<Coder["run"]>[0];
const calls: Run[] = [];
const finding = { text: "越界时错误地放行", path: "a.ts", line: 2, severity: "blocking", confidence: "confirmed" };
const answer = (input: Run, session = "review-one") => {
  input.step({ thread: session });
  input.step({ said: JSON.stringify({ findings: [finding], unchecked: [] }) });
};
const codex = (respond: (input: Run) => void = answer): Coder => ({
  id: "codex", name: "Codex", strictResume: true, readOnly: cwd => cwd === root,
  run(input) {
    calls.push(input);
    respond(input);
    return { done: Promise.resolve(), stop: async () => true };
  },
});
const git = (...args: string[]) => {
  const run = Bun.spawnSync(["git", ...args], { cwd: root });
  if (run.exitCode) throw Error(run.stderr.toString());
  return run.stdout.toString().trim();
};
function boot(coders = [codex()]) {
  const code = codePackage({ home, dir: join(home, "code"), rules: () => ({}), coders: () => coders, always: true });
  runner = openReviewRunner(join(home, "review.db"), work, code.startReview, Date.now);
}
beforeEach(() => {
  calls.length = 0;
  home = mkdtempSync(join(tmpdir(), "xw-deep-review-"));
  root = join(home, "repo"); work = join(home, "work");
  mkdirSync(root); mkdirSync(work);
  git("init", "-q", "-b", "main", "--object-format=sha1");
  git("config", "user.name", "Fixture"); git("config", "user.email", "fixture@example.invalid");
  const commit = (subject: string) => {
    writeFileSync(join(root, "a.ts"), "const marker = 'SOURCE_MARKER';\n" + subject + "\n");
    git("add", "--", "a.ts"); git("commit", "-qm", subject);
    return git("rev-parse", "HEAD");
  };
  base = commit("base"); first = commit("first"); second = commit("second");
  writeFileSync(join(root, "a.ts"), "uncommitted");
  boot();
});
afterEach(() => { runner.close(); rmSync(home, { force: true, recursive: true }); });
const task = (n = 1): ReviewTask => ({
  link: { deliveryId: "review" + n, rev: 1, attemptId: "attempt" + n, nodeId: "local", jobRef: "J" + n },
  candidateId: "candidate" + n, cwd: "~/repo", oid: n === 1 ? first : second, base,
  repository: { root, gitDir: join(root, ".git"), commonDir: join(root, ".git"), objectFormat: "sha1" },
  scope: [], files: [], before: [], authorAgent: "codex", requirements: ["不能放行"],
  deep: { series: "one", goal: "核对越界处理", authorThread: "writer-one",
    ...(n === 1 ? {} : { previous: "attempt1", previousOid: first, focus: "复核第一个问题" }) },
});
async function review(t: ReviewTask) {
  runner.start(t);
  for (const limit = Date.now() + 3000; Date.now() < limit && runner.status(t.link).state === "running";) await Bun.sleep(5);
  return runner.status(t.link);
}

test("三个作者都交给同机只读 Codex；只发目标和短指令，按固定提交定位，不能拿未提交的文件核行号", async () => {
  runner.close();
  boot([{ ...codex(), id: "other", readOnly: () => true, run() { throw Error("不能换人"); } }, codex()]);
  for (const [n, authorAgent] of ["codex", "claude", "agy"].entries()) {
    const t = task();
    t.authorAgent = authorAgent;
    t.deep!.series += n; t.link.attemptId += n;
    t.files = [{ path: "a.ts", mode: "100644", blob: git("rev-parse", first + ":a.ts"), text: "SOURCE_MARKER".repeat(5000) }];
    expect(await review(t)).toMatchObject({ state: "done", result: { findings: [finding] } });
    const input = calls[n];
    expect(input.mode).toBe("look");
    expect(input.cwd).toBe(root);
    expect(input.thread).toBeUndefined();
    expect(input.prompt.length).toBeLessThan(220);
    for (const term of ["只读", first, base, "核对越界处理"]) expect(input.prompt).toContain(term);
    expect(input.prompt).not.toMatch(/\$deep-review|SKILL\.md|[\/.]skills\/|JSON|findings|unchecked/i);
    for (const term of ["SOURCE_MARKER", "writer-one", "uncommitted"]) expect(input.prompt).not.toContain(term);
    expect(runner.start(t).state).toBe("done");
  }
  expect(calls).toHaveLength(3);
  expect(readFileSync(join(root, "a.ts"), "utf8")).toBe("uncommitted");
});

test("补验穿过节点重启，严格接上一次真实评审会话，保留发布前的基线和本次重点", async () => {
  expect((await review(task())).state).toBe("done");
  runner.close(); boot();
  const t = task(2);
  expect((await review(t)).state).toBe("done");
  expect(calls[1]).toMatchObject({ cwd: root, mode: "look", thread: "review-one", requireExistingSession: true });
  for (const term of [first, second, "复核第一个问题"]) expect(calls[1].prompt).toContain(term);
  expect(calls[1].prompt).not.toMatch(/review-one|核对越界处理|不能放行|JSON|findings|unchecked/);
  expect(calls[1].prompt).not.toMatch(/\$deep-review|SKILL\.md/i);
  const stale = task(3);
  expect((await review(stale)).state).toBe("failed");
  expect(calls).toHaveLength(2);
});

test("缺少上次会话、作者或其他任务冒用、仓库或上次提交不符都不能另起补验", async () => {
  expect((await review(task(2))).state).toBe("failed");
  expect(calls).toHaveLength(0);
  expect((await review(task())).state).toBe("done");
  const changed = task(3); changed.deep!.series = "other";
  const writer = task(4); writer.deep!.authorThread = "review-one";
  const repo = task(5); repo.repository.gitDir += "/other";
  const old = task(6); old.deep!.previousOid = base;
  const node = task(7); node.link.nodeId = "other-node";
  for (const t of [changed, writer, repo, old, node]) expect((await review(t)).state).toBe("failed");
  expect(calls).toHaveLength(1);
});

test("没有只读 Codex 不选其他执行器；补验不接收悄悄换掉的会话", async () => {
  runner.close();
  boot([{ ...codex(), id: "claude" }, { ...codex(), readOnly: () => false }]);
  expect((await review(task())).state).toBe("failed");
  expect(calls).toHaveLength(0);
  runner.close(); boot([codex(input => answer(input, input.thread ? "new-thread" : "review-one"))]);
  const start = task(); start.link.attemptId = "fresh"; start.deep!.series = "fresh";
  const retry = task(2); retry.deep!.previous = "fresh"; retry.deep!.series = "fresh";
  expect((await review(start)).state).toBe("done");
  expect((await review(retry)).state).toBe("failed");
  expect(calls).toHaveLength(2);
});

for (const issue of ["回到作者", "没报会话", "越界行号", "越界路径"] as const) test("评审回执不可信：" + issue, async () => {
  runner.close();
  boot([codex(input => {
    if (issue !== "没报会话") input.step({ thread: issue === "回到作者" ? "writer-one" : "review-one" });
    const one = { ...finding, ...(issue === "越界行号" ? { line: 3 } : issue === "越界路径" ? { path: "../a.ts" } : {}) };
    input.step({ said: JSON.stringify({ findings: [one], unchecked: [], thread: "forged" }) });
  })]);
  expect((await review(task())).state).toBe("failed");
});

test("首评一句话定位改动，原会话直接追问，回执保留自然语言原文", async () => {
  runner.close();
  const opinion = "没有阻断项。\n\n**建议** 再看空输入，示例 \x60{}\x60。";
  boot([codex(job => job.step({ thread: "review-one", said: opinion }))]);
  const t = task();
  t.deep!.goal = "Issue #46 原需求\n\n" + "不重复下发".repeat(800);
  t.requirements = ["冗长验收".repeat(100)];
  expect(await review(t)).toMatchObject({ state: "done", result: { text: opinion } });
  expect(calls[0].prompt).toContain("Issue #46");
  expect(calls[0].prompt.length).toBeLessThan(220);
  expect(calls[0].prompt).not.toMatch(/冗长验收|不重复下发|JSON|findings|unchecked/);
  const ask = task(2);
  ask.oid = first;
  expect(await review(ask)).toMatchObject({ state: "done", result: { text: opinion } });
  expect(calls[1].thread).toBe("review-one");
  expect(calls[1].prompt).toContain("复核第一个问题");
  expect(calls[1].prompt.length).toBeLessThan(60);
});
