import { Database } from "bun:sqlite";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Devices } from "../../app/devices.ts";
import { bench, type Bench } from "../../exam/bench.ts";
import { fauxBrain } from "../../exam/faux.ts";
import type { CoreOptions } from "../../core.ts";
import type { Coder } from "../code.ts";
import { type Board, issuesPackage } from "../issues/issues.ts";
import { openHands } from "../node/hands.ts";
import { Nodes } from "../node/nodes.ts";

/** 考题：改代码的活不能卡死。重启接着干，停得下来，没人验会说，额度用完回去排队，换谁做都接得上。 */
setDefaultTimeout(20_000);
let dir = "", lab: Bench | undefined;
const opened: Nodes[] = [];
afterEach(() => {
  lab?.dispose(); lab = undefined;
  for (const one of opened.splice(0)) one.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

type Ask = Parameters<Coder["run"]>[0];
const TASK = "修好导出时间；验收：检查导出测试";
async function open(run: (ask: Ask, turn: number, commit: (text: string) => void) => ReturnType<Coder["run"]>, more: Partial<Coder> = {}, options: Partial<CoreOptions> = {}) {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "xw-recovery-")));
  const cwd = join(dir, "repo"), hub = join(dir, "hub");
  mkdirSync(cwd);
  const git = (...args: string[]) => {
    const got = Bun.spawnSync(["git", ...args], { cwd, stderr: "pipe" });
    if (got.exitCode) throw new Error(got.stderr.toString());
    return got.stdout.toString().trim();
  };
  git("init", "-qb", "main"); git("config", "user.name", "Fixture"); git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(cwd, "export.txt"), "单位不明\n");
  git("add", "export.txt"); git("commit", "-qm", "A");
  const commit = (text: string) => { writeFileSync(join(cwd, "export.txt"), text); git("add", "export.txt"); git("commit", "-qm", text.trim()); };
  const asks: Ask[] = [], state = { problem: undefined as string | undefined };
  const coder: Coder = { id: "codex", name: "假执行器", strictResume: true, problem: () => state.problem, ...more,
    run(ask) { asks.push(ask); return run(ask, asks.length, commit); } };
  /** 像真的重启那样，执行那一层也重新开一份。 */
  const machine = async () => {
    const hands = await openHands({ dir: hub, home: dir, now: Date.now, rules: () => ({}), coders: () => [coder], isolate: async () => false });
    const nodes = new Nodes({ dir: hub, hands, devices: new Devices(hub, { now: Date.now }), rules: () => ({}), used() {}, changed() {} });
    opened.push(nodes);
    const issues = issuesPackage({ dir: join(dir, "issues"), now: () => lab?.clock.now() ?? Date.now(), home: () => dir, own: () => undefined });
    return { packages: [...nodes.packages(), issues], review: nodes, changes: nodes, issues };
  };
  let now = await machine();
  const { issues: _first, ...first } = now;
  const b = lab = await bench({ ...first, ...options });
  return { b, cwd, git, asks, state, changes: () => b.core.changes!, board: () => (now.issues.page!.view() as Board).issues, press: (body: Record<string, unknown>) => now.issues.page!.press(body),
    async restart() { now = await machine(); const { issues: _issues, ...rest } = now; b.swap(rest); await b.reboot(); },
    async say(task = TASK) { b.core.gate.request("job_code", { project: cwd, task }, await b.turn("owner", task)); b.end(); await b.pass(6); } };
}
async function until(check: () => unknown) {
  const end = Date.now() + 4000;
  for (;;) try { lab!.core.tick(); check(); return; } catch (error) { if (Date.now() > end) throw error; await Bun.sleep(15); }
}
const claims = () => lab!.core.store.all("select * from delivery_claims");
const never = () => new Promise<void>(() => undefined);

test("改到一半玄武重启，接着原来那段对话干完，照常等验收", async () => {
  const x = await open((ask, turn, commit) => {
    ask.step({ thread: "写到一半", ran: { command: "bun test export.test.ts", code: 1 } });
    if (turn === 1) return { done: never(), stop: async () => true };
    commit("单位为秒\n");
    ask.step({ said: "改完了", ran: { command: "bun test export.test.ts", code: 0 } });
    return { done: Promise.resolve(), stop: async () => true };
  });
  await x.say();
  await until(() => expect(x.asks).toHaveLength(1));
  await x.restart();
  await until(() => expect(x.changes().forJob(1)?.phase).toBe("checking"));
  expect(x.asks).toHaveLength(2);
  expect(x.asks[1].thread).toBe("写到一半");
  expect(x.asks[1].prompt).toContain("重启过");
  expect(x.changes().forJob(1)!.evidence.map(one => one.exitCode)).toEqual([1, 1, 0]);
  expect(x.changes().forJob(1)!.candidate?.head).toBe(x.git("rev-parse", "HEAD"));
  expect(claims()).toEqual([]);
});

test("重启后接不上的，主人叫停就算停，项目让出来给下一件", async () => {
  const x = await open((ask, turn, commit) => {
    ask.step({ thread: `第 ${turn} 段` });
    if (turn === 1) return { done: never(), stop: async () => true };
    commit("单位为秒\n");
    ask.step({ said: "改完了" });
    return { done: Promise.resolve(), stop: async () => true };
  });
  await x.say();
  await until(() => expect(x.asks).toHaveLength(1));
  x.state.problem = "刚好用不了";
  await x.restart();
  await until(() => expect(x.changes().forJob(1)?.phase).toBe("unknown"));
  expect(claims()).toHaveLength(1);
  expect(await x.b.core.stop(["J1"], "主人叫停")).toContain("重启过");
  expect(x.changes().forJob(1)?.phase).toBe("stopped");
  expect(x.b.core.jobs.row(1).state).toBe("stopped");
  expect(claims()).toEqual([]);
  x.state.problem = undefined;
  await x.say("再修一次导出时间；验收：检查导出测试");
  await until(() => expect(x.changes().forJob(2)?.phase).toBe("checking"));
  expect(x.asks).toHaveLength(2);
});

test("第一次没确认停下的还占着项目，再停一次停住了才让出来", async () => {
  let sure = false;
  const x = await open(ask => { ask.step({ thread: "停不住" }); return { done: never(), stop: async () => sure }; });
  await x.say();
  await until(() => expect(x.asks).toHaveLength(1));
  expect(await x.b.core.stop(["J1"], "主人叫停")).toContain("未确认停下");
  expect(x.changes().forJob(1)?.phase).toBe("unknown");
  expect(claims()).toHaveLength(1);
  sure = true;
  await x.b.core.stop(["J1"], "主人叫停");
  expect(x.changes().forJob(1)?.phase).toBe("stopped");
  expect(claims()).toEqual([]);
});

test("半小时没人验就停在那里告诉主人；主脑没额度的时候不算时间", async () => {
  let paused = true;
  const { brain } = await fauxBrain();
  Object.assign(brain, { online: false });
  brain.quotaPaused = () => paused;
  const x = await open((ask, _turn, commit) => {
    commit("单位为秒\n");
    ask.step({ thread: "做完了", said: "改完了" });
    return { done: Promise.resolve(), stop: async () => true };
  }, {}, { brain });
  await x.say();
  await until(() => expect(x.changes().forJob(1)?.phase).toBe("checking"));
  await x.b.pass(3600);
  expect(x.changes().forJob(1)?.phase).toBe("checking");
  paused = false;
  await x.b.pass(29 * 60);
  expect(x.changes().forJob(1)?.phase).toBe("checking");
  await x.b.pass(2 * 60);
  expect(x.changes().forJob(1)).toMatchObject({ phase: "blocked", reason: expect.stringContaining("没人验") });
  expect(x.b.core.store.all("select body from inbox where who='result'").some(row => String(row.body).includes("没人验"))).toBe(true);
});

test("看板的活额度用完回去排队，到点接着原来的对话做，改了一半的文件也算它自己的", async () => {
  const x = await open((ask, turn, commit) => {
    ask.step({ thread: "看板这段" });
    if (turn === 1) {
      writeFileSync(join(x.cwd, "export.txt"), "改了一半\n");
      return { done: Promise.reject(new Error("You’ve hit your usage limit. Try again in ~240 min.")), stop: async () => true };
    }
    commit("单位为秒\n");
    ask.step({ said: "改完了" });
    return { done: Promise.resolve(), stop: async () => true };
  });
  await x.press({ act: "create", project: x.cwd, goal: "修复导出时间", queue: true });
  await until(() => expect(x.changes().forJob(1)?.phase).toBe("blocked"));
  await until(() => expect(x.board()[0].status).toBe("queued"));
  expect(x.board()[0].note).toContain("额度恢复");
  expect(x.b.core.store.all("select * from inbox where who='result'")).toEqual([]);
  await x.b.pass(60);
  expect(x.asks).toHaveLength(1);
  await x.b.pass(240 * 60);
  await until(() => expect(["checking", "blocked"]).toContain(x.changes().forJob(2)?.phase ?? ""));
  expect(x.changes().forJob(2)).toMatchObject({ phase: "checking", candidate: { commits: [{ paths: ["export.txt"] }], others: [], leftovers: [], paths: ["export.txt"] } });
  expect(x.asks[1].prompt).toContain("export.txt 是上一轮留下还没提交的");
  expect(x.asks[1].thread).toBe("看板这段");
  await until(() => expect(x.board()[0].status).toBe("doing"));
  const db = new Database(join(dir, "issues/issues.db"), { readonly: true });
  try { expect(db.query("select * from quota_wait").all()).toEqual([]); } finally { db.close(); }
});

test("额度用完留下的半截改动，接着做完也没提交的，照实告诉玄武没有提交，也没说原因", async () => {
  const x = await open((ask, turn) => {
    ask.step({ thread: "看板这段", said: "好了" });
    if (turn > 1) return { done: Promise.resolve(), stop: async () => true };
    writeFileSync(join(x.cwd, "export.txt"), "改了一半\n");
    return { done: Promise.reject(new Error("usage_limit_reached")), stop: async () => true };
  });
  await x.press({ act: "create", project: x.cwd, goal: "修复导出时间", queue: true });
  await until(() => expect(x.board()[0].status).toBe("queued"));
  await x.b.pass(31 * 60);
  await until(() => expect(x.changes().forJob(2)).toMatchObject({ phase: "checking", candidate: { commits: [], leftovers: ["export.txt"] } }));
  const letter = String(x.b.core.store.get("select body from inbox where who='result' order by id desc limit 1")?.body);
  for (const said of ["没有这件活的新提交", "也没说没提交的原因", "这段时间改过没提交的，说不准是谁改的：export.txt"]) expect(letter).toContain(said);
});

test("Claude 做的，验收没过也能接着改，接不上原对话时看得到之前的交代和结果", async () => {
  const x = await open((ask, turn, commit) => {
    commit(`第 ${turn} 次\n`);
    ask.step({ thread: "claude-对话", said: `第 ${turn} 次说改好了`, ran: { command: "bun test export.test.ts", code: turn === 1 ? 1 : 0 } });
    return { done: Promise.resolve(), stop: async () => true };
  }, { id: "claude", name: "Claude", strictResume: false });
  await x.say();
  await until(() => expect(x.changes().forJob(1)?.phase).toBe("checking"));
  const view = x.changes().forJob(1)!;
  x.changes().check({ deliveryId: view.deliveryId, rev: view.rev, candidateId: view.candidateId!, attemptId: view.attemptId,
    items: [{ requirementId: "r1", verdict: "fail", refs: [view.evidence[0].id], reason: "导出时间的测试没通过" }] }, view.attemptId);
  await until(() => expect(x.changes().forJob(2)?.phase).toBe("checking"));
  expect(x.asks[1]).toMatchObject({ thread: "claude-对话" });
  expect(x.asks[1].requireExistingSession).toBeUndefined();
  expect(x.asks[1].prompt).toContain("导出时间的测试没通过");
  expect(x.asks[1].whole).toContain("第 1 次说改好了");
});

test("Claude 做的看板单，补充后重新排队也接得上", async () => {
  const x = await open((ask, turn, commit) => {
    commit(`第 ${turn} 次\n`);
    ask.step({ thread: "claude-对话", said: "改好了" });
    return { done: Promise.resolve(), stop: async () => true };
  }, { id: "claude", name: "Claude", strictResume: false });
  await x.press({ act: "create", project: x.cwd, goal: "修复导出时间", queue: true });
  await until(() => expect(x.changes().forJob(1)?.phase).toBe("checking"));
  await x.press({ act: "move", issues: [1], to: "queued", note: "还要校对总时长" });
  await x.b.pass(6);
  await until(() => expect(["checking", "blocked", "failed"]).toContain(x.changes().forJob(2)?.phase ?? ""));
  expect(x.changes().forJob(2)?.phase).toBe("checking");
  expect(x.asks[1].prompt).toContain("校对总时长");
});
