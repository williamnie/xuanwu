import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { createHash } from "node:crypto";
import type { CreatedFileEvidence } from "./takeovers.ts";
import { bench, type Bench } from "../exam/bench.ts";
import type { Worker } from "../package.ts";
import { inspectTarget } from "../packages/node/inspectTarget.ts";
import { readHandover } from "../packages/node/handover.ts";
import { readSubjects, writeSubject } from "../subjectRoutes.ts";

let lab: Bench | undefined, repo = "";
afterEach(() => { lab?.dispose(); lab = undefined; if (repo) rmSync(repo, { recursive: true, force: true }); repo = ""; });
const git = (...args: string[]) => {
  const got = Bun.spawnSync(["git", ...args], { cwd: repo, stderr: "pipe" });
  if (got.exitCode) throw new Error(got.stderr.toString());
};
const subjectKey = `session:${"b".repeat(64)}`;
async function open() {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "xw-takeover-")));
  git("init", "-qb", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(repo, "plan.md"), "旧版");
  git("add", "--", "plan.md");
  git("commit", "-qm", "旧版");
  const starts: Array<Parameters<Worker["start"]>[0]> = [], stops: string[] = [];
  const target = { nodeId: "local", cwd: repo, authorAgent: "codex" };
  const createdFiles: CreatedFileEvidence[] = [];
  const activity = { ...target, agent: "codex", id: "owner-session", promptAt: 100, stopAt: 200, busy: true, pending: false, lastOwner: "最后一个要求", createdFiles };
  const b = lab = await bench(clock => {
    const inspect = (value: unknown, signal?: AbortSignal) => inspectTarget(value, { home: repo, work: repo, rules: {}, now: () => clock.now(), log() {}, signal });
    return {
      packages: [{ id: "remote", actions: [], reviewTarget: async () => target, takeoverSession: async () => ({ ...activity }) },
        { id: "code", actions: [], workers: [{
          name: "code", level: "change", description: "测试编辑器", params: Type.Object({}), start(input) {
            starts.push(input);
            return { stop: async () => { stops.push(input.id); return 0; } };
          },
        }] }],
      review: { inspectTarget: inspect, startReview: async task => ({ link: task.link, state: "failed", reason: "没有用到评审" }),
        reviewStatus: async link => ({ link, state: "unknown" }), stopReview: async link => ({ link, state: "stopped" }) },
      changes: { inspectTarget: inspect, changeTarget: () => target,
        changeHandover: ({ nodeId, cwd }, fields) => readHandover({ v: 1, nodeId, cwd, block: [], ...fields }, { home: repo, work: repo, rules: {}, log() {} }) },
    };
  });
  const device = { id: "phone-fixture", name: "测试手机" };
  const owner = { actor: "device:phone-fixture", device, current: () => true };
  const { version } = await (await readSubjects(b.core, "subjects", new URL(`http://localhost/api/subjects?view=commits&key=${subjectKey}`), owner)).json();
  const request = { op: "takeover", requestId: "takeover-request-1", subjectKey, version, instruction: "接着修改 plan.md，完成后留在本机" };
  return { b, starts, stops, activity, device, request, put: (input: object) => writeSubject(b.core, input, owner) };
}
async function until(assert: () => void) {
  const end = Date.now() + 5000;
  for (;;) {
    try { assert(); return; }
    catch (error) { if (Date.now() >= end) throw error; await Bun.sleep(25); lab!.core.tick(); }
  }
}

test("同一会话只接手一次，等本人停下才新开，本人回来就叫停", async () => {
  const { b, starts, stops, activity, device, request, put } = await open();
  const response = await put(request);
  expect(response.status).toBe(200);
  const { result } = await response.json();
  expect((await (await put({ ...request, requestId: "takeover-request-2" })).json()).result).toEqual(result);
  expect((await put({ ...request, requestId: "takeover-other", instruction: "删掉它" })).status).toBe(409);
  expect(b.core.gate.approve(Number(result.actionRef.slice(1)), device.id)).toBe(true);
  await b.pass(10);
  expect(starts).toHaveLength(0);
  activity.busy = false;
  await b.pass(35);
  await until(() => expect(starts).toHaveLength(1));
  expect(starts[0]).toMatchObject({ args: { project: repo }, change: { limit: "local" } });
  expect(starts[0].args?.continue).toBeUndefined();
  expect(starts[0].change?.author).toBeUndefined();
  activity.promptAt = 300;
  activity.busy = true;
  await b.pass(35);
  await until(() => expect(stops).toEqual([starts[0].id]));
  expect(b.core.store.get("select state,known from todos where id=?", result.todoId)).toMatchObject({ state: "stopped", known: expect.stringContaining("主人") });
  expect(starts).toHaveLength(1);
}, 12_000);

test("无法确认改动归属时保留暂存区，接手授权也不能开工", async () => {
  const { b, starts, activity, device, request, put } = await open();
  activity.busy = false;
  writeFileSync(join(repo, "plan.md"), "没认出是谁改的");
  git("add", "--", "plan.md");
  const { result } = await (await put(request)).json();
  b.core.gate.approve(Number(result.actionRef.slice(1)), device.id);
  await b.pass(35);
  await b.pass(1);
  await until(() => expect(b.core.store.get("select known from todos where id=?", result.todoId)?.known).toContain("归属"));
  expect(starts).toHaveLength(0);
  expect(Bun.file(join(repo, "plan.md")).size).toBe(Buffer.byteLength("没认出是谁改的"));
}, 8000);

test("接手范围只带原会话已核实的新文件，别的暂存内容不交给编辑器修改", async () => {
  const { b, starts, activity, device, request, put } = await open();
  activity.busy = false;
  const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: repo }).stdout.toString().trim();
  writeFileSync(join(repo, "owner-notes.md"), "本人会话创建");
  activity.createdFiles.push({ root: repo, path: "owner-notes.md", head, at: 150, digest: createHash("sha256").update("本人会话创建").digest("hex") });
  writeFileSync(join(repo, "plan.md"), "别的来源已经暂存");
  git("add", "--", "plan.md");
  const reply = await put({ ...request, instruction: "把 owner-notes.md 的剩余说明补完整" });
  expect(reply.status).toBe(200);
  const { result } = await reply.json();
  expect(b.core.gate.approve(Number(result.actionRef.slice(1)), device.id)).toBe(true);
  await b.pass(5); await b.pass(31);
  await until(() => expect(starts).toHaveLength(1));
  expect(starts[0].task).toContain('只改这些文件：["owner-notes.md"]');
  expect(await Bun.file(join(repo, "plan.md")).text()).toBe("别的来源已经暂存");
}, 12_000);

test("接手已跟踪文件时核对写入证据的基线和当前暂存", async () => {
  const { b, starts, activity, device, request, put } = await open();
  activity.busy = false;
  const readGit = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: repo }).stdout.toString().trim();
  const head = readGit("rev-parse", "HEAD"), base = readGit("rev-parse", "HEAD:plan.md");
  const content = "本人改的说明，还差收尾";
  writeFileSync(join(repo, "plan.md"), content);
  activity.createdFiles.push({ root: repo, path: "plan.md", head, base, at: 150, digest: createHash("sha256").update(content).digest("hex") });
  const response = await put(request);
  expect(response.status).toBe(200);
  const { result } = await response.json();
  expect(b.core.gate.approve(Number(result.actionRef.slice(1)), device.id)).toBe(true);
  await b.pass(5); await b.pass(31);
  await until(() => expect(starts).toHaveLength(1));
  expect(starts[0].task).toContain('只改这些文件：["plan.md"]');
  expect(readGit("diff", "--cached", "--name-only")).toBe("");
}, 12_000);
