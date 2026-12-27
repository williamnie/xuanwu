import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Devices } from "../../app/devices.ts";
import { bench, type Bench } from "../../exam/bench.ts";
import type { Coder } from "../code.ts";
import { type Board, issuesPackage } from "../issues/issues.ts";
import { openHands } from "../node/hands.ts";
import { Nodes } from "../node/nodes.ts";

let dir = "", lab: Bench | undefined, nodes: Nodes | undefined;
afterEach(() => { lab?.dispose(); nodes?.close(); lab = nodes = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

async function open(options: { commit?: boolean; remote?: boolean } = {}) {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "xw-change-")));
  const cwd = join(dir, "repo"), hub = join(dir, "hub");
  mkdirSync(cwd);
  const git = (...args: string[]) => {
    const got = Bun.spawnSync(["git", ...args], { cwd, stderr: "pipe" });
    if (got.exitCode) throw new Error(got.stderr.toString());
    return got.stdout.toString().trim();
  };
  git("init", "-qb", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(cwd, "export.txt"), "单位不明\n");
  git("add", "export.txt");
  git("commit", "-qm", "A");
  const base = git("rev-parse", "HEAD");
  const starts: Array<Parameters<Coder["run"]>[0]> = [];
  let offeredToShip = 0;
  if (options.remote) git("remote", "add", "origin", join(dir, "fake-remote.git"));
  const coder: Coder = { id: "codex", name: "假执行器", run(job) {
    starts.push(job);
    if (job.prompt.includes("主人同意了这一次推送")) offeredToShip++;
    writeFileSync(join(cwd, "export.txt"), "单位为秒\n");
    if (options.commit !== false) {
      git("add", "--", "export.txt");
      git("commit", "-qm", "B");
    }
    job.step({ thread: "author-fictional-session", said: "已经全部测过，一切通过" });
    return { done: Promise.resolve(), async stop() { return true; } };
  } };
  const hands = await openHands({ dir: hub, home: dir, now: Date.now, rules: () => ({}), coders: () => [coder], isolate: async () => false });
  nodes = new Nodes({ dir: hub, hands, devices: new Devices(hub, { now: Date.now }), rules: () => ({}), used() {}, changed() {} });
  const issues = issuesPackage({ dir: join(dir, "issues"), now: Date.now, home: () => dir, own: () => undefined });
  const opened = lab = await bench({ packages: [...nodes.packages(), issues], review: nodes, changes: nodes });
  return { opened, issues, cwd, base, git, starts, ship: () => offeredToShip };
}

async function wait(check: () => unknown) {
  const end = Date.now() + 4000;
  for (;;) {
    try { check(); return; } catch (error) { if (Date.now() > end) throw error; await Bun.sleep(15); }
  }
}

for (const source of ["chat", "issue"] as const) test(`${source} 的修改没拿到验收证据，旧推送参数不交给编辑器`, async () => {
  const { opened, issues, cwd, base, git, starts, ship } = await open();
  const task = "修复导出时间；验收检查导出字段；推上去";
  if (source === "chat") {
    opened.core.gate.request("job_code", { project: cwd, task, then: "push" }, await opened.turn("owner", task));
    await opened.pass(6);
  } else {
    await issues.outside!({ act: "create", by: "Fixture", issues: [{
      key: "one", project: cwd, title: "修复导出时间", body: `${task}\n\n## 验收标准\n- 检查导出字段`, then: "push",
    }] }, "本机");
    await issues.page!.press({ act: "move", issues: [1], to: "queued" });
    await opened.pass(6);
  }
  await wait(() => {
    opened.core.tick();
    expect(starts).toHaveLength(1);
  });
  expect(starts[0].prompt).not.toContain("主人同意了这一次推送");
  expect(starts[0].prompt).not.toContain("；推上去");
  expect(ship()).toBe(0);
  await wait(() => {
    opened.core.tick();
    expect(opened.core.changes!.forJob(1)).toMatchObject({
      source, phase: "checking", limit: "push", before: { head: base }, candidate: { head: git("rev-parse", "HEAD") }, evidence: [],
    });
  });
  expect(git("rev-parse", "HEAD")).not.toBe(base);
  if (source === "issue") expect((issues.page!.view() as Board).issues[0].status).toBe("doing");
});

test("明确不提交时按未提交内容取证，保留旧提交", async () => {
  const { opened, cwd, git, base, starts } = await open({ commit: false });
  const task = "修复导出时间；这次不要提交";
  opened.core.gate.request("job_code", { project: cwd, task }, await opened.turn("owner", task));
  await opened.pass(6);
  await wait(() => {
    opened.core.tick();
    expect(opened.core.changes!.forJob(1)).toMatchObject({
      phase: "checking", limit: "local", candidate: { head: base, dirty: [expect.objectContaining({ path: "export.txt", kind: "file" })] },
    });
  });
  expect(git("rev-parse", "HEAD")).toBe(base);
  expect(starts[0].prompt).toContain("这次不要提交");
});

test("真实推送会不会上线还没核清时，编辑阶段也先停下", async () => {
  const { opened, cwd, starts } = await open({ remote: true });
  const task = "修复导出时间";
  opened.core.gate.request("job_code", { project: cwd, task }, await opened.turn("owner", task));
  await opened.pass(6);
  await wait(() => {
    opened.core.tick();
    expect(opened.core.changes!.forJob(1)).toMatchObject({ phase: "blocked", reason: expect.stringContaining("上线") });
  });
  expect(starts).toHaveLength(0);
});
