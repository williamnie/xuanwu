import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bench, type Bench } from "../../exam/bench.ts";
import { buildTools } from "../../tools.ts";
import { codePackage, type Coder, splitCodeResult } from "../code.ts";
import { issuesPackage, type Board } from "./issues.ts";

let lab: Bench, dir: string;
afterEach(() => { lab?.dispose(); rmSync(dir, { recursive: true, force: true }); });

/** 假主脑照技能里的门槛和交代单调工具。项目、提交、派活、回信和看板都走真程序。 */
async function start(lines: number, topic = "排序", agents = ["codex", "claude"], reply = "没发现问题") {
  dir = mkdtempSync(join(tmpdir(), "xuanwu-review-"));
  const project = mkdtempSync(join(dir, "项目"));
  const git = (...args: string[]) => {
    const run = Bun.spawnSync(["git", "-c", "user.name=测试", "-c", "user.email=test@example.test", ...args], { cwd: project });
    if (run.exitCode) throw new Error(run.stderr.toString());
    return run.stdout.toString().trim();
  };
  git("init", "-q", "-b", "main");
  git("commit", "--allow-empty", "-qm", "无关提交");
  const before = git("rev-parse", "--short", "HEAD");
  const runs: Array<{ agent: string } & Parameters<Coder["run"]>[0]> = [];
  const coders: Coder[] = agents.map(agent => ({ id: agent, name: agent, run(input) {
    runs.push({ agent, ...input });
    if (input.mode === "change") {
      writeFileSync(join(project, topic), (input.job + "\n").repeat(lines));
      git("add", topic);
      git("commit", "-qm", topic);
      input.step({ thread: "原对话", said: "测试过了" });
    } else input.step({ thread: "复查对话", said: reply });
    return { done: Promise.resolve(), stop: async () => true };
  } }));
  const issues = issuesPackage({ dir, now: Date.now, home: () => dir, own: () => undefined });
  lab = await bench({ packages: [codePackage({ dir: join(dir, "code"), home: dir, rules: () => ({}), coders: () => coders }), issues] });
  const call = async (name: string, args: object) => ((await buildTools(lab.core).find(t => t.name === name)!.execute("", args as never, undefined, undefined, undefined as never)).content[0] as { text: string }).text;
  const status = () => (issues.page!.view() as Board).issues[0].status;
  await issues.page!.press({ act: "create", project, goal: `修好${topic}，验收看测试`, queue: true });
  await lab.settle();
  const note = lab.core.store.get("select note from inbox where channel='code'")!.note;
  expect(note).toContain("issue-loop");
  await lab.turn("result", "做完了", { followsUp: true });
  const steps = (await call("use_skill", { name: "issue-loop" })).split("## 做完了")[1].split("\n## ")[0];
  const diff = await call("look_code", { job: "J1" });
  expect(diff).toContain(`增删 ${lines} 行`);
  const rule = steps.split("\n").find(line => line.includes("超过") && line.includes("job_code_look"))!;
  const limit = Number(rule.match(/超过约?\s*(\d+)\s*行/)![1]);
  expect(limit).toBe(200);
  const task = steps.match(/^ *> (.*)$/m)![1];
  const [commit] = splitCodeResult(lab.core.jobs.state(1)!.result).commits;
  if (Number(diff.match(/增删 (\d+) 行/)![1]) > limit || rule.includes(topic)) {
    const params = lab.core.jobs.workers.get("code_look")!.params!.properties;
    expect(params.agent).toMatchObject({ description: expect.stringContaining("复查") });
    expect(params.continue).toBeUndefined();
    const agent = agents.find(id => id !== runs[0].agent) ?? runs[0].agent;
    await call("job_code_look", { project, agent, task: task.replace("<编号>", "1").replace("<原活>", "J1").replace("<提交>", commit.hash) });
    await lab.settle();
    expect(status()).toBe("doing");
    expect(runs[1].prompt).toContain(commit.hash);
    expect(runs[1].prompt).not.toContain(before);
    expect(runs[1].prompt).not.toContain("测试过了");
    const letter = lab.core.store.get("select body from inbox where channel='code_look'")!;
    expect(letter.body).toContain("Issue #1");
    expect(letter.body).toContain(reply);
    await lab.turn("result", String(letter.body), { followsUp: true });
  }
  const move = async (to: string, note: string) => {
    await call("move_issue", { issues: ["Issue #1"], to, note });
    await lab.settle();
  };
  if (runs.length === 1) await move("done", "看过改动和测试");
  else if (lab.core.jobs.state(2)!.result === "没发现问题") {
    const to = steps.match(/没发现问题.*直接.*(done|queued)/)![1];
    await move(to, "测试过了，复查没发现问题");
  }
  return { runs, steps, status, move, call };
}

test("大改动换一家开新对话，只复查本次提交；没问题直接完成", async () => {
  const { runs, steps, status } = await start(240);
  expect(runs.map(r => [r.mode, r.agent, r.thread])).toEqual([["change", "codex", undefined], ["look", "claude", undefined]]);
  for (const part of ["Issue #1", "J1", "只看", "什么情况下会坏", "最多 5 条", "不提风格"]) expect(runs[1].prompt).toContain(part);
  expect(steps).toMatch(/优先换一家.*新对话/);
  expect([status(), runs.length]).toEqual(["done", 2]);
});

test("普通小改动不派复查", async () => {
  const { runs, steps, status } = await start(3);
  expect(steps).toMatch(/小改动不派/);
  expect([status(), runs.length]).toEqual(["done", 1]);
});

test("只动两行数据迁移也复查；只有一家也另开对话，真问题交回原对话补一次", async () => {
  const problem = "旧数据没有日期时会报错";
  const { runs, steps, move, call } = await start(2, "数据迁移", ["codex"], problem);
  for (const topic of ["登录", "密钥", "关口", "数据迁移", "备份"]) expect(steps).toContain(topic);
  expect(runs[1]).toMatchObject({ mode: "look", agent: "codex", thread: undefined });
  expect(steps).toMatch(/复查过.*note.*queued/);
  expect(steps).toMatch(/只复查一轮.*自己验/);
  await move("queued", `复查过：${problem}`);
  expect(runs[2]).toMatchObject({ mode: "change", thread: "原对话" });
  expect(runs[2].prompt).toContain(problem);
  expect(await call("look_issues", { issue: "Issue #1" })).toContain(`复查过：${problem}`);
  expect(await call("look_code", { job: "J3" })).toContain("增删 4 行");
  await move("done", "补完验过旧数据");
  expect(runs).toHaveLength(3);
});
