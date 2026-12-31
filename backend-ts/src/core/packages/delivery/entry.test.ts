import { oldApprovals } from "./legacyDispatchFixture.ts";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Mail } from "../../inbox.ts";
import { buildTools } from "../../tools.ts";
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
  const starts: Array<Parameters<Coder["run"]>[0]> = [], looks: typeof starts = [];
  let offeredToShip = 0;
  if (options.remote) git("remote", "add", "origin", join(dir, "fake-remote.git"));
  const coder: Coder = { id: "codex", name: "假执行器", strictResume: true, readOnly: () => !!options.unchecked, run(job) {
    if (job.mode === "look") {
      looks.push(job);
      job.step({ thread: "review-only", said: JSON.stringify({ findings: [], unchecked: options.unchecked }) });
      return { done: Promise.resolve(), stop: async () => true };
    }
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
  return { opened, issues, cwd, base, git, starts, looks, ship: () => offeredToShip };
}

async function wait(check: () => unknown) {
  const end = Date.now() + 4000;
  for (;;) {
    try { check(); return; } catch (error) { if (Date.now() > end) throw error; await Bun.sleep(15); }
  }
}

for (const source of ["chat", "issue"] as const) test(`${source} 的修改没拿到验收证据，旧推送参数不交给编辑器`, async () => {
  const { opened, issues, cwd, base, git, starts, ship } = await open();
  oldApprovals(opened.core);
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

test("明确不提交时不多出提交，说得出目录里改了哪个文件", async () => {
  const { opened, cwd, git, base, starts } = await open({ commit: false });
  const task = "修复导出时间；这次不要提交";
  opened.core.gate.request("job_code", { project: cwd, task }, await opened.turn("owner", task));
  await opened.pass(6);
  await wait(() => {
    opened.core.tick();
    expect(opened.core.changes!.forJob(1)).toMatchObject({
      phase: "checking", limit: "local", candidate: { head: base, commits: [], leftovers: ["export.txt"] },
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

test("升级前已批准的开工单不能获得直接推送权，缺少旧配置时停下", async () => {
  const { opened, cwd, starts } = await open({ remote: true });
  oldApprovals(opened.core);
  const task = "修复导出时间";
  opened.core.gate.request("job_code", { project: cwd, task, then: "push" }, await opened.turn("owner", "修复导出时间，推上去"));
  await opened.pass(6);
  await wait(() => {
    opened.core.tick();
    expect(opened.core.changes!.forJob(1)).toMatchObject({ phase: "blocked", reason: expect.stringContaining("上线") });
  });
  expect(starts).toHaveLength(0);
});

test("检查没有退出码的照实写给玄武，验不验得过由它判断；别的版本、别处的检查编号不收", async () => {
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
      const change = opened.core.changes!.forJob(1)!, { id } = change.evidence[0];
      const check = (refs: number[], candidateId = change.candidateId!) => opened.core.changes!.check({ deliveryId: change.deliveryId, rev: change.rev, candidateId, attemptId: change.attemptId,
        items: [{ requirementId: "r1", verdict: "pass", refs, reason: "导出测试通过，覆盖时间说明" }] }, change.attemptId);
      expect(() => check([id], "另一个版本")).toThrow();
      expect(() => check([id + 100])).toThrow("编号");
      expect(opened.core.changes!.forJob(1)?.phase).toBe("checking");
      check([id]);
      await wait(() => {
        opened.core.tick();
        expect(opened.core.changes!.forJob(1)).toMatchObject({ phase: "delivered", limit: "commit" });
      });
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

test("测试跑过以后又改了一笔才提交，不拿先后挡着，验的是最后提交的那一版", async () => {
  const { opened, cwd, git } = await open({ ran: { command: "bun test ./export.test.ts", code: 0 }, changeAfterTest: true });
  const task = "修好导出时间；验收：检查导出测试";
  opened.core.gate.request("job_code", { project: cwd, task }, await opened.turn("owner", task));
  await opened.pass(6);
  await wait(() => {
    opened.core.tick();
    expect(opened.core.changes!.forJob(1)).toMatchObject({ phase: "checking", evidence: [{ exitCode: 0 }] });
  });
  const change = opened.core.changes!.forJob(1)!;
  expect(change.candidate).toMatchObject({ head: git("rev-parse", "HEAD"), commits: [{ subject: "C", paths: ["export.txt"] }] });
  opened.core.changes!.check({
    deliveryId: change.deliveryId, rev: change.rev, candidateId: change.candidateId!, attemptId: change.attemptId,
    items: [{ requirementId: "r1", verdict: "pass", refs: [change.evidence[0].id], reason: "看过最后的改动，也跑过测试" }],
  }, change.attemptId);
  await wait(() => { opened.core.tick(); expect(opened.core.changes!.forJob(1)?.phase).toBe("delivered"); });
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

test("点名要跑的测试有一个没跑，那一条写没验，结果里先说还有一条没验", async () => {
  const { opened, cwd } = await open({ ran: { command: "bun test ./export.test.ts", code: 0 } });
  const task = "修复导入和导出\n## 验收标准\n- 运行 export.test.ts\n- 运行 import.test.ts";
  opened.core.gate.request("job_code", { project: cwd, task }, await opened.turn("owner", task));
  await opened.pass(6);
  const changes = opened.core.changes!;
  await wait(() => { opened.core.tick(); expect(changes.forJob(1)?.phase).toBe("checking"); });
  const view = changes.forJob(1)!, check = (ids: string[]) => changes.check({
    deliveryId: view.deliveryId, rev: view.rev, candidateId: view.candidateId!, attemptId: view.attemptId,
    items: ids.map((requirementId, i) => i ? { requirementId, verdict: "unknown", refs: [], reason: "没跑" } : { requirementId, verdict: "pass", refs: [view.evidence[0].id], reason: "跑过" }),
  }, view.attemptId);
  expect(view.requirements).toHaveLength(2);
  expect(() => check(["r1"])).toThrow();
  check(["r1", "r2"]);
  await wait(() => { opened.core.tick(); expect(changes.forJob(1)?.phase).toBe("delivered"); });
  expect(changes.forJob(1)?.reason).toStartWith("还有 1 条没验：运行 import.test.ts（没跑）");
});

// 旧执行器即使返回空数组也要把意见交给主脑，不能由格式触发放行。
async function acceptReview(opened: Bench, job: number, decision = "accept", cases?: unknown[]) {
  const { core } = opened;
  await wait(() => { core.tick(); expect(core.changes!.forJob(job)?.verdict?.awaitingReview).toBe(true); });
  const view = core.changes!.forJob(job)!;
  const mail = core.store.get<Mail>("select * from inbox where key=?", "change-review:" + view.attemptId + ":" + view.verdict!.reviewId)!;
  const turn = await opened.turn("result", mail.body);
  turn.mails = [mail];
  core.changes!.decideReview({ decision, reason: "已核对原验收和评审意见", ...(cases && { cases }) }, turn);
}

for (const missed of [true, false]) test(`独立复查有没看成的，照样收下，结果里先写没验 ${missed}`, async () => {
  const { opened, cwd, git } = await open({ ran: { command: "bun test export.test.ts", code: 0 }, unchecked: missed ? ["没能核实单位"] : [] });
  const task = "修好并独立复查，验收：检查导出时间单位";
  opened.core.gate.request("job_code", { project: cwd, task }, await opened.turn("owner", task));
  await opened.pass(6);
  const changes = opened.core.changes!;
  await wait(() => { opened.core.tick(); expect(changes.forJob(1)?.phase).toBe("checking"); });
  const view = changes.forJob(1)!;
  git("switch", "-qc", "other"); // 复查按提交号看，主人这时打开哪个分支都一样
  changes.check({ deliveryId: view.deliveryId, rev: view.rev, candidateId: view.candidateId!, attemptId: view.attemptId,
    review: "deep", items: [{ requirementId: "r1", verdict: "pass", refs: [view.evidence[0].id], reason: "导出测试通过" }] }, view.attemptId);
  await acceptReview(opened, 1);
  await wait(() => {
    opened.core.tick();
    expect(["blocked", "delivered"]).toContain(changes.forJob(1)!.phase);
  });
  const result = changes.forJob(1)!;
  expect(result.phase).toBe("delivered");
  if (missed) expect(result.reason).toMatch(/^还有 1 条没验：.*没能核实单位/);
  else expect(result.reason).toStartWith("验过了");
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
    expect(view.phase).toBe("checking");
    expect(view.candidate).toMatchObject(commit ? { commits: Array(job).fill({ subject: "B" }), others: [], leftovers: [] } : { head: base, commits: [], leftovers: ["export.txt"] });
    ran.code = 0;
    changes.check({ deliveryId: view.deliveryId, rev: view.rev, candidateId: view.candidateId!, attemptId: view.attemptId,
      ...(commit ? { review: "deep" } : {}), items: [{ requirementId: "r1", verdict: job === 1 ? "fail" : "pass", refs: [view.evidence[0].id], reason: "导出单位检查" }] }, view.attemptId);
  }
  if (commit) await acceptReview(opened, 2);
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

async function heldIssue(cases?: unknown[]) {
  const x = await open({ repairs: true, unchecked: [] });
  const { opened, issues, cwd } = x, { core } = opened;
  await issues.page!.press({ act: "create", project: cwd, goal: "核对导出单位", queue: true });
  const check = async (job: number, initial = false) => {
    await wait(() => { core.tick(); expect(core.changes!.forJob(job)?.phase).toBe("checking"); });
    const v = core.changes!.forJob(job)!;
    core.changes!.check({ deliveryId: v.deliveryId, attemptId: v.attemptId, rev: v.rev, candidateId: v.candidateId!,
      ...(initial ? { review: "deep" } : {}),
      items: v.requirements.map(one => ({ requirementId: one.id, verdict: "pass", reason: "核实导出" })) }, v.attemptId);
  };
  await check(1, true);
  await acceptReview(opened, 1, "hold", cases);
  await wait(() => { core.tick(); expect(issues.reportIssue!(1)?.status).toBe("needs_user"); });
  return { ...x, core, check };
}

test("看板从等你重新排队时续回原作者和原评审，主脑没重填评审号也不漏验", async () => {
  const { core, issues, opened, starts, looks, git, check } = await heldIssue();
  const first = git("rev-parse", "HEAD");
  await issues.page!.press({ act: "move", issues: [1], to: "queued", note: "按评审意见补精度" });
  await opened.pass(6);
  const id = Number(issues.reportIssue!(1)!.job!.slice(1));
  await check(id);
  await acceptReview(opened, id);
  expect(starts).toHaveLength(2);
  expect(starts[1]).toMatchObject({ thread: "author-fictional-session", requireExistingSession: true });
  expect(looks).toHaveLength(2);
  expect(looks[1]).toMatchObject({ thread: "review-only", requireExistingSession: true });
  expect(looks[1].prompt).toContain(first + ".." + git("rev-parse", "HEAD"));
  await wait(() => { core.tick(); expect(issues.reportIssue!(1)?.status).toBe("done"); });
}, 15000);

test("主人只复核历史提交，原评审读回后由主脑决定，原卡不放行、依赖不派、同一封信不重发", async () => {
  const { core, issues, opened, starts, looks, git, cwd } = await heldIssue();
  await issues.outside!({ act: "create", issues: [{ project: cwd, title: "后续工作", body: "跟进\n## 验收标准\n收到跟进结果", after: ["Issue #1"] }] }, "本机");
  await issues.page!.press({ act: "move", issues: [2], to: "queued" });
  const oid = git("rev-parse", "HEAD");
  const tool = buildTools(core).find(t => t.name === "recheck_issue_review")!;
  const request = async (source: "owner" | "result", body: string, options = {}) => {
    await opened.turn(source, body);
    const got = await tool.execute("audit", { issue: 1, job: "J1", oid, ...options } as never, undefined, undefined, undefined as never);
    return (got.content[0] as { text: string }).text;
  };
  const ask = "只读复核 Issue #1 J1 " + oid;
  expect(await request("result", ask)).toContain("没做");
  expect(await request("owner", ask, { job: "J2" })).toContain("没做");
  expect(await request("owner", ask, { oid: "a".repeat(40) })).toContain("没做");
  expect(await request("owner", ask, { thread: "12345678-9abc-7def-9012-34567890abcd" })).toContain("没做");
  expect(await request("owner", ask)).not.toContain("没做");
  await acceptReview(opened, 1);
  await wait(() => { core.tick(); expect(issues.reportIssue!(1)?.note).toContain("技术复核通过"); });
  expect(looks).toHaveLength(2);
  expect(looks[1]).toMatchObject({ thread: "review-only", requireExistingSession: true });
  expect(issues.reportIssue!(1)?.status).toBe("needs_user");
  expect(issues.reportIssue!(2)?.status).toBe("queued");
  expect(starts).toHaveLength(1);
}, 15000);

test("一句再看看，经主脑派回原作者、自动续原评审，技术验收后仍不释放依赖", async () => {
  const { core, opened, issues, cwd, git, starts, looks } = await heldIssue();
  await issues.outside!({ act: "create", issues: [{ project: cwd, title: "后续", body: "跟进\n## 验收标准\n不提前放行", after: ["Issue #1"] }] }, "本机");
  await issues.page!.press({ act: "move", issues: [2], to: "queued" });
  const pending = issues.reportIssue!(2)!;
  const original = git("rev-parse", "HEAD");
  opened.end();
  core.store.run("update inbox set state='done'");
  const { fauxBrain } = await import("../../exam/faux.ts");
  const { fauxAssistantMessage: say, fauxToolCall: call } = await import("@earendil-works/pi-ai");
  const decisions: string[] = [];
  const choose = (decision: string, reason: string) => (ctx: { messages: unknown[] }) => {
    expect(JSON.stringify(ctx.messages)).toContain("decide_code_review");
    decisions.push(decision);
    return say(call("decide_code_review", { decision, reason }), { stopReason: "toolUse" });
  };
  core.options.brain = (await fauxBrain([
    choose("repair", "保留输入精度并补上用例"), say(""),
    choose("accept", "已核实修复版本与回归"), say(""), say(""),
  ])).brain;
  core.ownerSays("再看看 1", "网页", "only-once");
  core.ownerSays("再看看 1", "网页", "only-once");
  const until = Date.now() + 11000;
  while (Date.now() < until) {
    await opened.pass(2);
    if (issues.reportIssue!(1)?.note.includes("技术复核通过")) break;
    await Bun.sleep(25);
  }
  expect(decisions).toEqual(["repair", "accept"]);
  expect(starts).toHaveLength(2);
  expect(starts[1]).toMatchObject({ thread: "author-fictional-session", requireExistingSession: true });
  expect(starts[1].prompt).toContain("保留输入精度");
  expect(looks).toHaveLength(3);
  for (const look of looks.slice(1)) expect(look).toMatchObject({ thread: "review-only", requireExistingSession: true, mode: "look" });
  expect(looks[2].prompt).toContain(original + ".." + git("rev-parse", "HEAD"));
  const card = issues.reportIssue!(1)!;
  const view = core.changes!.forJob(Number(card.job!.slice(1)))!;
  expect(view).toMatchObject({ phase: "accepted", reviewState: "accepted" });
  expect(card.note).toContain("技术复核通过");
  expect(card.status).toBe("needs_user");
  expect(issues.reportIssue!(2)).toMatchObject({ status: "queued", job: null, updated: pending.updated });
  expect(core.jobs.state(Number(card.job!.slice(1)))?.state).toBe("done");
  expect(core.changes!.stoppable()).toHaveLength(0);
  const { reportFacts } = await import("./reportFacts.ts");
  const report = await reportFacts(core, card.job!);
  expect(report).toContain("待放行");
  expect(report).not.toContain("交付受阻");
}, 18000);

test("原卡自动定位只接受主人本轮明确编号；重复复核不重复投递，明确只读不能派修", async () => {
  const { core, opened, issues, looks, starts } = await heldIssue();
  const tool = buildTools(core).find(t => t.name === "recheck_issue_review")!;
  const send = async (who: "owner" | "other", body: string) => {
    await opened.turn(who, body);
    const got = await tool.execute("request", { issue: 1 } as never, undefined, undefined, undefined as never);
    return (got.content[0] as { text: string }).text;
  };
  expect(await send("other", "再看看 1")).toContain("没做");
  expect(await send("owner", "再看看 10")).toContain("没做");
  expect(await send("owner", "只读复核 #1，先别改")).not.toContain("没做");
  expect(await send("owner", "再看看 1")).not.toContain("没做");
  await expect(acceptReview(opened, 1, "repair")).rejects.toThrow();
  await acceptReview(opened, 1, "accept");
  await wait(() => { core.tick(); expect(issues.reportIssue!(1)?.note).toContain("技术复核通过"); });
  expect(core.changes!.forJob(1)).toMatchObject({ phase: "accepted", reviewState: "accepted" });
  expect(looks).toHaveLength(2);
  expect(starts).toHaveLength(1);
  expect(await send("owner", "复核一下 Issue #1")).not.toContain("没做");
  await acceptReview(opened, 1, "hold");
  await wait(() => { core.tick(); expect(issues.reportIssue!(1)?.note).toContain("复核暂未通过"); });
  expect(core.changes!.forJob(1)).toMatchObject({ phase: "blocked", reviewState: "held" });
  expect(looks[2].thread).toBe("review-only");
}, 15000);

test("升级重启只纠正有原评审回执的历史验收，再说短句仍能从同一评审接回", async () => {
  const { core, issues, opened, starts, looks } = await heldIssue();
  opened.end();
  core.ownerSays("再看看 1", "网页");
  await acceptReview(opened, 1);
  await wait(() => { core.tick(); expect(issues.reportIssue!(1)?.note).toContain("技术复核通过"); });
  const view = core.changes!.forJob(1)!;
  const simulateOld = () => {
    const store = opened.core.store;
    store.run("update deliveries set phase='blocked' where delivery_id=?", view.deliveryId);
    store.run("update delivery_attempts set state='blocked' where attempt_id=?", view.attemptId);
    store.run("update jobs set state='failed' where id=1");
  };
  simulateOld();
  await opened.reboot();
  expect(opened.core.changes!.forJob(1)?.phase).toBe("accepted");
  expect(opened.core.jobs.state(1)?.state).toBe("done");
  expect(issues.reportIssue!(1)?.status).toBe("needs_user");
  expect(looks).toHaveLength(2);
  await opened.reboot();
  expect(looks).toHaveLength(2);
  opened.core.ownerSays("再看看 #1", "网页");
  await acceptReview(opened, 1);
  expect(looks).toHaveLength(3);
  expect(looks.at(-1)?.thread).toBe("review-only");
  expect(starts).toHaveLength(1);
  simulateOld();
  const newest = opened.core.changes!.forJob(1)!.verdict!.reviewId!;
  opened.core.store.run("update deliveries set phase='failed' where delivery_id=?", newest);
  await opened.reboot();
  expect(opened.core.changes!.forJob(1)?.phase).toBe("blocked");
  expect(opened.core.jobs.state(1)?.state).toBe("failed");
}, 15000);

for (const mode of ["限定新增", "优先", "限定原项"]) test(`R23/R50 主人${mode}两项，同版评审保留原话，后续发现不能自行扩权`, async () => {
  const limited = mode !== "优先", original = mode === "限定原项";
  const cases = ["-1", "-2"].map(input => ({ requirementId: "r1", cause: "负值丢失", input,
    expected: input + " 秒", actual: "0 秒", evidence: "export.txt:1", kind: "defect" }));
  const { core, issues, opened, check, starts } = await heldIssue(original ? cases : undefined);
  const note = limited ? "只修这两处，其他先别动" : "继续修这两处";
  await issues.page!.press({ act: "move", issues: [1], to: "queued", note });
  await opened.pass(6);
  const id = Number(issues.reportIssue!(1)!.job!.slice(1));
  await check(id);
  await wait(() => { core.tick(); expect(core.changes!.forJob(id)?.verdict?.awaitingReview).toBe(true); });
  const view = core.changes!.forJob(id)!;
  const mail = core.store.get<Mail>("select * from inbox where key=?", "change-review:" + view.attemptId + ":" + view.verdict!.reviewId)!;
  expect(mail.body).toContain(note);
  const turn = await opened.turn("result", mail.body);
  turn.mails = [mail];
  core.changes!.decideReview({ decision: "repair", reason: original ? "原两处未修复" : "新增导出错误", cases }, turn);
  if (limited && !original) {
    expect(core.changes!.forJob(id)?.phase).toBe("blocked");
    expect(starts).toHaveLength(2);
  } else {
    expect(core.changes!.forJob(id)?.phase).not.toBe("blocked");
    await wait(() => { core.tick(); expect(starts).toHaveLength(3); });
    expect(starts[2].prompt).toContain("负值丢失");
    if (limited) expect(starts[2].prompt).toContain(note);
    else expect(starts[2].prompt).not.toContain("只修这两处");
  }
  expect(core.gate.open()).toHaveLength(0);
}, 15000);

test("R27 只有意见副本没有这次执行回执，重启不能恢复已验收", async () => {
  const { core, issues, opened } = await heldIssue();
  opened.end();
  core.ownerSays("再看看 1", "网页");
  await acceptReview(opened, 1);
  await wait(() => { core.tick(); expect(issues.reportIssue!(1)?.note).toContain("技术复核通过"); });
  const view = core.changes!.forJob(1)!;
  core.store.run("update deliveries set phase='blocked' where delivery_id=?", view.deliveryId);
  core.store.run("update delivery_attempts set receipt_json=null where delivery_id=?", view.verdict!.reviewId!);
  await opened.reboot();
  expect(opened.core.changes!.forJob(1)?.phase).toBe("blocked");
}, 15000);

test("R39 带着附件说再看看：只复核，不派作者返工", async () => {
  const { core, opened, starts } = await heldIssue(), turn = await opened.turn("owner", "再看看 1");
  turn.mails[0].files = JSON.stringify([{ id: "f", name: "要求.txt" }]);
  const got = await buildTools(core).find(t => t.name === "recheck_issue_review")!.execute("r", { issue: 1 } as never, undefined, undefined, undefined as never);
  expect((got.content[0] as { text: string }).text).toContain("这次只读，不派作者");
  expect(starts).toHaveLength(1);
}, 15000);
