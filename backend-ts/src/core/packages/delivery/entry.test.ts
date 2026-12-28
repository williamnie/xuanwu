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

async function open(options: { unchecked?: string[]; commit?: boolean; remote?: boolean; ran?: { command: string; code: number | null }; changeAfterTest?: boolean; repairs?: boolean } = {}) {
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
  const coder: Coder = { id: "codex", name: "假执行器", strictResume: true, run(job) {
    starts.push(job);
    if (job.prompt.includes("主人同意了这一次推送")) offeredToShip++;
    writeFileSync(join(cwd, "export.txt"), options.repairs ? `第 ${starts.length} 次改动\n` : "单位为秒\n");
    if (options.changeAfterTest) {
      job.step({ ran: options.ran, thread: "author-fictional-session" });
      const done = Bun.sleep(700).then(() => {
        writeFileSync(join(cwd, "export.txt"), "后来又改了\n");
        git("add", "--", "export.txt");
        git("commit", "-qm", "C");
        job.step({ said: "已经全部测过，一切通过" });
      });
      return { done, async stop() { return true; } };
    }
    if (options.commit !== false) {
      git("add", "--", "export.txt");
      git("commit", "-qm", "B");
    }
    job.step({ thread: "author-fictional-session", said: "已经全部测过，一切通过", ran: options.ran });
    return { done: Promise.resolve(), async stop() { return true; } };
  } };
  const reviewer: Coder = { id: "review", name: "独立检查", readOnly: () => true, run(job) {
    job.step({ said: JSON.stringify({ findings: [], unchecked: options.unchecked }) });
    return { done: Promise.resolve(), stop: async () => true };
  } };
  const hands = await openHands({ dir: hub, home: dir, now: Date.now, rules: () => ({}), coders: () => options.unchecked ? [coder, reviewer] : [coder], isolate: async () => false });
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

test("远端查不到时，只在本地改的照做，不碰推送", async () => {
  const { opened, cwd, starts, git, base } = await open({ remote: true });
  const task = "修复导出时间";
  opened.core.gate.request("job_code", { project: cwd, task }, await opened.turn("owner", task));
  await opened.pass(6);
  await wait(() => {
    opened.core.tick();
    expect(opened.core.changes!.forJob(1)).toMatchObject({ phase: "checking", limit: "commit" });
  });
  expect(starts).toHaveLength(1);
  expect(git("rev-parse", "HEAD")).not.toBe(base);
  expect(opened.core.changes!.effectSource(opened.core.changes!.forJob(1)!.deliveryId)).toBeUndefined();
});

test("主人要推送，真实推送会不会上线还没核清时，编辑阶段也先停下", async () => {
  const { opened, cwd, starts } = await open({ remote: true });
  const task = "修复导出时间";
  opened.core.gate.request("job_code", { project: cwd, task, then: "push" }, await opened.turn("owner", "修复导出时间，推上去"));
  await opened.pass(6);
  await wait(() => {
    opened.core.tick();
    expect(opened.core.changes!.forJob(1)).toMatchObject({ phase: "blocked", reason: expect.stringContaining("上线") });
  });
  expect(starts).toHaveLength(0);
});

test("缺退出码不能盖验收章，原候选的真实通过证据才可交回本地结果", async () => {
  for (const code of [null, 0]) {
    const { opened, cwd } = await open({ ran: { command: "bun test ./export.test.ts", code } });
    try {
      const task = "修好导出时间；验收：检查导出测试";
      opened.core.gate.request("job_code", { project: cwd, task }, await opened.turn("owner", task));
      await opened.pass(6);
      await wait(() => {
        opened.core.tick();
        expect(opened.core.changes!.forJob(1)).toMatchObject({ phase: "checking", evidence: [{ exitCode: code }] });
      });
      const change = opened.core.changes!.forJob(1)!;
      const check = { deliveryId: change.deliveryId, rev: change.rev, candidateId: change.candidateId!, attemptId: change.attemptId,
        items: [{ requirementId: "r1", verdict: "pass" as const, refs: [change.evidence[0].id], reason: "导出测试通过，覆盖时间说明" }] };
      expect(() => opened.core.changes!.check({ ...check, candidateId: "另一个版本" }, change.attemptId)).toThrow();
      if (code === null) {
        expect(() => opened.core.changes!.check(check, change.attemptId)).toThrow("退出码");
        expect(opened.core.changes!.forJob(1)?.phase).toBe("checking");
      } else {
        opened.core.changes!.check(check, change.attemptId);
        await wait(() => {
          opened.core.tick();
          expect(opened.core.changes!.forJob(1)).toMatchObject({ phase: "delivered", limit: "commit" });
        });
      }
    } finally {
      opened.dispose();
      nodes?.close();
      rmSync(dir, { recursive: true, force: true });
      lab = nodes = undefined;
    }
  }
});

test("看板模型不能凭一段自报结束，主人亲手结单保留手工结论", async () => {
  const { opened, issues, cwd } = await open();
  await issues.page!.press({ act: "create", project: cwd, goal: "修复导出时间", queue: true });
  await wait(() => {
    opened.core.tick();
    expect(opened.core.changes!.forJob(1)?.phase).toBe("checking");
  });
  const action = issues.actions.find(one => one.name === "move_issue")!;
  expect(await action.run({ issues: [1], to: "done", note: "它说测过了" }, "")).toMatchObject({ ok: false });
  expect((issues.page!.view() as Board).issues[0].status).toBe("doing");
  await issues.page!.press({ act: "move", issues: [1], to: "done" });
  expect((issues.page!.view() as Board).issues[0]).toMatchObject({ status: "done", note: expect.stringContaining("自己定的") });
  expect(opened.core.changes!.forJob(1)).toMatchObject({ phase: "manual", evidence: [] });
});

test("实际通过的测试不能覆盖测试之后又变了的内容", async () => {
  const { opened, cwd } = await open({ ran: { command: "bun test ./export.test.ts", code: 0 }, changeAfterTest: true });
  const task = "修好导出时间；验收：检查导出测试";
  opened.core.gate.request("job_code", { project: cwd, task }, await opened.turn("owner", task));
  await opened.pass(6);
  await wait(() => {
    opened.core.tick();
    expect(opened.core.changes!.forJob(1)).toMatchObject({ phase: "checking", evidence: [{ exitCode: 0 }] });
  });
  const change = opened.core.changes!.forJob(1)!;
  expect(() => opened.core.changes!.check({
    deliveryId: change.deliveryId, rev: change.rev, candidateId: change.candidateId!, attemptId: change.attemptId,
    items: [{ requirementId: "r1", verdict: "pass", refs: [change.evidence[0].id], reason: "测试确实通过过" }],
  }, change.attemptId)).toThrow("不是待交付版本");
});

test("实际失败的验收交回同一作者，修后重验，第三次失败停住", async () => {
  const { opened, cwd, starts } = await open({ ran: { command: "bun test ./export.test.ts", code: 1 }, repairs: true });
  const task = "修好导出时间；验收：检查导出测试";
  opened.core.gate.request("job_code", { project: cwd, task }, await opened.turn("owner", task));
  await opened.pass(6);
  const candidates: string[] = [];
  for (const job of [1, 2, 3]) {
    await wait(() => {
      opened.core.tick();
      expect(opened.core.changes!.forJob(job)).toMatchObject({ phase: "checking", evidence: [{ exitCode: 1 }] });
    });
    const view = opened.core.changes!.forJob(job)!;
    candidates.push(view.candidateId!);
    opened.core.changes!.check({
      deliveryId: view.deliveryId, rev: view.rev, candidateId: view.candidateId!, attemptId: view.attemptId,
      items: [{ requirementId: "r1", verdict: "fail", refs: [view.evidence[0].id], reason: "导出时间的测试没通过" }],
    }, view.attemptId);
  }
  expect(new Set(candidates).size).toBe(3);
  expect(starts.map(one => [one.thread, one.requireExistingSession])).toEqual([
    [undefined, undefined], ["author-fictional-session", true], ["author-fictional-session", true],
  ]);
  expect(opened.core.changes!.forJob(3)).toMatchObject({ phase: "blocked", reason: expect.stringContaining("两次") });
  await Bun.sleep(40);
  expect(starts).toHaveLength(3);
});

test("全停把已经改完但还在验收的事也冻结，重启后旧验收不能再让它做", async () => {
  const { opened, cwd, starts } = await open({ ran: { command: "bun test ./export.test.ts", code: 1 } });
  const task = "修好导出时间；验收：检查导出测试";
  opened.core.gate.request("job_code", { project: cwd, task }, await opened.turn("owner", task));
  await opened.pass(6);
  await wait(() => {
    opened.core.tick();
    expect(opened.core.changes!.forJob(1)?.phase).toBe("checking");
  });
  const current = opened.core.changes!.forJob(1)!;
  await opened.core.pressStop("all");
  await opened.reboot();
  expect(opened.core.changes!.forJob(1)?.phase).toBe("stopped");
  expect(() => opened.core.changes!.check({
    deliveryId: current.deliveryId, rev: current.rev, candidateId: current.candidateId!, attemptId: current.attemptId,
    items: [{ requirementId: "r1", verdict: "fail", refs: [current.evidence[0].id], reason: "旧回信" }],
  }, current.attemptId)).toThrow();
  expect(starts).toHaveLength(1);
});

test("每个指定的测试文件都要有对应回执，不能拿导出测试替导入验收", async () => {
  const { opened, cwd } = await open({ ran: { command: "bun test ./export.test.ts", code: 0 } });
  const task = "修复导入和导出\n## 验收标准\n- 运行 export.test.ts\n- 运行 import.test.ts";
  opened.core.gate.request("job_code", { project: cwd, task }, await opened.turn("owner", task));
  await opened.pass(6);
  const changes = opened.core.changes!;
  await wait(() => { opened.core.tick(); expect(changes.forJob(1)?.phase).toBe("checking"); });
  const view = changes.forJob(1)!;
  expect(view.requirements).toHaveLength(2);
  expect(() => changes.check({
    deliveryId: view.deliveryId, rev: view.rev, candidateId: view.candidateId!, attemptId: view.attemptId,
    items: view.requirements.map(one => ({ requirementId: one.id, verdict: "pass", refs: [view.evidence[0].id], reason: "测试通过" })),
  }, view.attemptId)).toThrow("import.test.ts");
  expect(changes.forJob(1)?.phase).toBe("checking");
});

test("不同要求按实际检查分配证据，重复跑同一命令和帮助页不能增加覆盖", async () => {
  const { checkCoverage } = await import("./changeChecks.ts");
  const requirements = [{ id: "a", text: "导出" }, { id: "b", text: "导入" }];
  const records = ["bun test export.test.ts", "bun test export.test.ts", "bun test --help", "bun test import.test.ts"]
    .map((command, id) => ({ id: id + 1, command, exitCode: 0, coversCandidate: true }));
  const check = (refs: number[][]) => checkCoverage(requirements, records, requirements.map((one, i) =>
    ({ requirementId: one.id, verdict: "pass", refs: refs[i], reason: one.text })));
  expect(() => check([[1], [2, 3]])).toThrow();
  expect(() => check([[1, 4], [1]])).not.toThrow();
  expect(() => check([[1], [1]])).toThrow();
  requirements[0].text = "export.test.ts";
  requirements[1].text = "import.test.ts";
  records[0].command = "bun test export.test.ts import.test.ts";
  expect(() => check([[1], [1]])).not.toThrow();
  records[0].command = "bun test export.test.ts # import.test.ts";
  expect(() => check([[1], [1]])).toThrow();
});

for (const missed of [true, false]) test(`独立复查有未核实的要求时不交付，作者已有的运行证据仍有效 ${missed}`, async () => {
  const { opened, cwd } = await open({ ran: { command: "bun test export.test.ts", code: 0 }, unchecked: missed ? ["没能核实单位"] : [] });
  const task = "修好并独立复查，验收：检查导出时间单位";
  opened.core.gate.request("job_code", { project: cwd, task }, await opened.turn("owner", task));
  await opened.pass(6);
  const changes = opened.core.changes!;
  await wait(() => { opened.core.tick(); expect(changes.forJob(1)?.phase).toBe("checking"); });
  const view = changes.forJob(1)!;
  changes.check({ deliveryId: view.deliveryId, rev: view.rev, candidateId: view.candidateId!, attemptId: view.attemptId,
    items: [{ requirementId: "r1", verdict: "pass", refs: [view.evidence[0].id], reason: "导出测试通过" }] }, view.attemptId);
  await wait(() => {
    opened.core.tick();
    expect(["blocked", "delivered"]).toContain(changes.forJob(1)!.phase);
  });
  const result = changes.forJob(1)!;
  expect(result.phase).toBe(missed ? "blocked" : "delivered");
  if (missed) expect(result.reason).toContain("没能核实单位");
}, 12_000);

for (const [words, limit] of [
  ["修复导出时间，先别提交", "local"],
  ["修好导出时间，这次先别推", "commit"],
  ["修复导出时间，只推送，不上线", "push"],
  ["修复导出时间，只看不改", "blocked"],
] as const) test(`模型漏掉主人原话里的限制时仍沿用：${words}`, async () => {
  const { opened, cwd, starts } = await open({ commit: limit !== "local" });
  const task = "修复导出时间；验收：检查导出时间";
  opened.core.gate.request("job_code", { project: cwd, task, then: "deploy" }, await opened.turn("owner", words));
  await opened.pass(6);
  await wait(() => {
    opened.core.tick();
    const change = opened.core.changes!.forJob(1);
    if (limit === "blocked") expect(change?.phase).toBe("blocked");
    else expect(change?.phase).toBe("checking");
  });
  if (limit === "blocked") expect(starts).toHaveLength(0);
  else expect(opened.core.changes!.forJob(1)?.limit).toBe(limit);
});

for (const commit of [false, true]) test(`补做验收从第一次开工算起，提交=${commit}`, async () => {
  const ran = { command: "bun test export.test.ts", code: 1 };
  const { opened, cwd, base, starts } = await open({ commit, ran, repairs: true, unchecked: [] });
  const task = commit ? "修复导出并独立复查；验收：导出正确" : "修复导出，不要提交；验收：导出正确";
  const { core } = opened, changes = core.changes!;
  core.gate.request("job_code", { project: cwd, task }, await opened.turn("owner", task));
  await opened.pass(6);
  for (const job of [1, 2]) {
    await wait(() => { core.tick(); expect(["checking", "blocked"]).toContain(changes.forJob(job)?.phase ?? ""); });
    const view = changes.forJob(job)!;
    expect(view.candidate?.mixed).toEqual([]);
    expect(view.phase).toBe("checking");
    ran.code = 0;
    changes.check({ deliveryId: view.deliveryId, rev: view.rev, candidateId: view.candidateId!, attemptId: view.attemptId,
      items: [{ requirementId: "r1", verdict: job === 1 ? "fail" : "pass", refs: [view.evidence[0].id], reason: "导出单位检查" }] }, view.attemptId);
  }
  await wait(() => { core.tick(); expect(changes.forJob(2)?.phase).toBe("delivered"); });
  expect(starts[1].thread).toBe("author-fictional-session");
  if (commit) expect(core.delivery!.get(changes.forJob(2)!.verdict!.reviewId!)?.base).toBe(base);
}, 12_000);

test("看板同一个 Issue 补充后重新排队能交回原作者，旧的验收回信不能再用", async () => {
  const { opened, issues, cwd, starts } = await open({ repairs: true });
  const { core } = opened, changes = core.changes!;
  await issues.page!.press({ act: "create", project: cwd, goal: "修复导出时间", queue: true });
  await wait(() => { core.tick(); expect(changes.forJob(1)?.phase).toBe("checking"); });
  await issues.page!.press({ act: "move", issues: [1], to: "queued", note: "还需要校对导出总时长" });
  await opened.pass(6);
  await wait(() => { core.tick(); expect(["checking", "blocked"]).toContain(changes.forJob(2)?.phase ?? ""); });
  expect(changes.forJob(2)?.phase).toBe("checking");
  expect(changes.forJob(1)?.phase).toBe("stopped");
  expect(starts[1].thread).toBe("author-fictional-session");
  expect(starts[1].prompt).toContain("校对导出总时长");
}, 12_000);

test("超过能一次核对的验收项数，开工之前说明原因，不能让改完的活卡住", async () => {
  const { opened, issues, cwd, starts } = await open();
  const goal = "修复导出\n## 验收标准\n" + Array.from({ length: 13 }, (_, i) => "- 核对第" + (i + 1) + "项").join("\n");
  await issues.page!.press({ act: "create", project: cwd, goal, queue: true });
  await wait(() => { opened.core.tick(); expect(["checking", "blocked"]).toContain(opened.core.changes!.forJob(1)?.phase ?? ""); });
  expect(starts).toHaveLength(0);
  expect(opened.core.changes!.forJob(1)?.reason).toContain("12");
});
