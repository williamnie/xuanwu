import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "../../exam/bench.ts";
import { Type } from "typebox";
import type { Worker } from "../../package.ts";
import { buildTools } from "../../tools.ts";
import { subjectsOf } from "../../subjects.ts";
import type { EffectObservation, EffectPlan, EffectSource, ReleaseObservation, ReleaseProfile } from "./effectTypes.ts";
import type { HandoverFields } from "../node/handover.ts";
import { fakeHandover } from "./handoverFixture.ts";

const A = "a".repeat(40), P = "c".repeat(40), B = "b".repeat(40);
const target = { targetKey: "e".repeat(64), displayAddress: "https://example.invalid/fixture", ref: "refs/heads/main" };
let lab: Bench | undefined;
afterEach(() => { lab?.dispose(); lab = undefined; });

async function open(trigger: ReleaseProfile["trigger"] = "none") {
  const source: EffectSource = {
    deliveryId: "delivery-one", version: "owner-view-one", rev: 1, candidateId: "candidate-b", attemptId: "attempt-one",
    nodeId: "local", cwd: "~/project", oid: B, basis: A, limit: trigger === "none" ? "push" : "deploy",
    author: { jobRef: "J1", agent: "codex", thread: "same-thread" },
    repository: { root: "/fixture/project", gitDir: "/fixture/project/.git", commonDir: "/fixture/project/.git", branch: target.ref, objectFormat: "sha1" },
  };
  const profile: ReleaseProfile = { projectId: 1, revision: 3, remoteName: "origin", targetKey: target.targetKey, ref: target.ref, trigger,
    ...(trigger === "none" ? {} : { environment: "dev", riskAcknowledged: true, verify: { adapter: "fixture", resource: "dev", checks: ["export"] } }),
    ...(trigger === "manual" ? { build: { paths: ["export.md"] } } : {}) };
  const facts: EffectObservation & { authorRange: string[] } = {
    repository: source.repository, target, head: B, remoteBefore: A, range: [B], authorRange: [B], strictAuthor: true, fastForward: true,
  };
  const counters = { push: 0, deploy: 0, releaseReads: 0, trusted: true };
  let release: ReleaseObservation = { runId: "run-b", state: "running", sourceOid: B, checks: {} };
  let preparing: (() => void) | undefined;
  let originalPlan: EffectPlan | undefined;
  const writes: Array<Parameters<Worker["start"]>[0]> = [];
  const look = (fields?: HandoverFields) => fakeHandover(source.repository, [{ oid: A }, { oid: P, subject: "主人早先的" }, { oid: B, subject: "写明单位" }], fields);
  const world: Bench = lab = await bench({
    changes: {
      changeTarget: () => ({ nodeId: source.nodeId, cwd: source.cwd }),
      changePreflight: async () => ({ profile, remoteBefore: facts.remoteBefore }),
      changeHandover: async (_target, fields) => look(fields),
      inspectTarget: async input => ({ ...input as object, ok: true, v: 1, nodeId: "local", kind: "local", probeId: "fixture", observedAt: 1,
        facts: { ...source.repository, head: facts.head, recent: [], hasRemote: true,
          dirty: writes.length ? [{ index: ".", worktree: "M", path: "export.md", kind: "file", mode: "100644", digest: "f".repeat(64) }] : [] } }),
    },
    packages: [{ id: "release-fixture", actions: [], workers: [{
      name: "code", level: "change", params: Type.Object({}), description: "模拟本地修改",
      start(job) {
        writes.push(job);
        job.observe?.({ agent: "codex", thread: "same-thread", ran: { command: "bun test export.test.ts", code: 0 } });
        job.finish(true, "修了");
        return { stop: async () => 0 };
      },
    }], watchSources: () => [{ key: "fixture:qa", label: "假测试群", actors: [{ key: "tester:1", label: "测试同事" }] }] }],
    effects: {
      source: id => id === source.deliveryId ? source : undefined,
      profile: () => profile,
      trusted: id => id === "phone-fixture" && counters.trusted,
      facts: async () => facts,
      look: async (_source, fields) => look(fields),
      prepare: async plan => {
        originalPlan = plan;
        preparing?.();
        return { prepareId: "prepare-fixture", factsDigest: "facts-fixture", expiresAt: world.clock.now() + 20_000 };
      },
      start: async (ask, allow) => {
        if (!allow()) throw new Error("被叫停的动作不能开始");
        const kind = originalPlan!.kind;
        counters[kind]++;
        if (kind === "push") facts.remoteBefore = B;
        return { effectId: ask.effectId, nodeId: ask.nodeId, state: "ended", observedAt: world.clock.now() };
      },
      status: async (effectId, nodeId) => ({ effectId, nodeId, state: "unknown", observedAt: world.clock.now() }),
      stop: async (effectId, nodeId) => ({ effectId, nodeId, state: "unknown", observedAt: world.clock.now() }),
      release: async () => { counters.releaseReads++; return release; },
    },
  });
  const plan = () => world.core.effects!.plan(source.deliveryId, source.version, "push", { id: "phone-fixture", name: "测试手机" });
  return { world, writes, plan, facts, source, profile, counters, release(got: ReleaseObservation) { release = got; }, duringPrepare(work: () => void) { preparing = work; } };
}

test("底下压着别的提交，卡上列清楚哪个不是这次改的，点了才一起推", async () => {
  const { world, plan, facts, counters } = await open();
  facts.range = [P, B];
  await plan();
  const [card, ...rest] = world.core.gate.open(), said = world.core.gate.preview(card);
  expect(rest).toHaveLength(0);
  expect(said).toContain("推出去 2 个提交");
  expect(said).toContain(`${P} 主人早先的（不是这次改的`);
  expect(said).toContain(`${B} 写明单位`);
  expect(said).not.toContain("写明单位（不是");
  expect(counters.push).toBe(0);
  expect(world.core.gate.approve(card.id, "phone-fixture")).toBe(true);
  await world.settle();
  expect(counters.push).toBe(1);
});

test("网页不能批准，设备双点只推一次，再按实际分支验证", async () => {
  const { world, plan, counters } = await open();
  const first = await plan(), second = await plan();
  expect(first).toEqual(second);
  const card = world.core.gate.open()[0];
  expect(world.core.gate.preview(card)).toContain(B);
  expect(world.core.gate.approve(card.id)).toBe(false);
  expect(world.core.gate.approve(card.id, "phone-fixture")).toBe(true);
  expect(world.core.gate.approve(card.id, "phone-fixture")).toBe(false);
  await world.settle();
  expect(counters.push).toBe(1);
  expect(world.core.effects!.get(first.effectId)).toMatchObject({ occurred: "yes", verified: "pass" });
});

test("准备期间设备撤掉，不能把原作者唤醒", async () => {
  const { world, plan, counters, duringPrepare } = await open();
  const first = await plan();
  duringPrepare(() => { counters.trusted = false; });
  const card = world.core.gate.open()[0];
  expect(world.core.gate.approve(card.id, "phone-fixture")).toBe(true);
  await world.settle();
  expect(counters.push).toBe(0);
  expect(world.core.effects!.get(first.effectId)).toMatchObject({ occurred: "no" });
});

test("长期交付只认已配对手机确认的仓库分支范围，重放只占一次额度", async () => {
  const { world, source, profile, facts, counters } = await open();
  const effects = world.core.effects!, owner = { id: "phone-fixture", name: "测试手机" };
  const scope = await effects.draftScope(source.deliveryId, source.version, "push",
    { times: 1, period: "week", until: "2027-03-31" }, owner.name);
  const grantId = Number(scope.actionRef.slice(1));
  expect(world.core.gate.approve(grantId)).toBe(false);
  expect(world.core.gate.approve(grantId, owner.id)).toBe(true);
  const ask = () => effects.plan(source.deliveryId, source.version, "push", owner, scope.actionRef);
  const [first, duplicate] = await Promise.all([ask(), ask()]);
  expect(first).toEqual(duplicate);
  await world.settle();
  expect(counters.push).toBe(1);
  expect(world.core.store.get("select count(*) n from release_scope_claims where grant_id=?", grantId)?.n).toBe(1);

  Object.assign(source, { deliveryId: "delivery-second", version: "owner-view-two", candidateId: "candidate-c" });
  facts.remoteBefore = A;
  await expect(ask()).rejects.toThrow("次数");
  expect(counters.push).toBe(1);
  profile.revision++;
  await expect(ask()).rejects.toThrow("范围");
  profile.revision--;
  await world.core.pressStop(scope.actionRef);
  await expect(ask()).rejects.toThrow("授权");
  expect(world.core.gate.open()).toHaveLength(0);
});

test("推送即上线只跟这次流水线，重启后上线失败也不再推或另行部署", async () => {
  const { world, plan, counters, release } = await open("auto");
  const first = await plan(), card = world.core.gate.open()[0];
  expect(world.core.gate.approve(card.id, "phone-fixture")).toBe(true);
  await world.settle();
  expect(world.core.effects!.get(first.effectId)).toMatchObject({ occurred: "yes", verified: "pending" });
  release({ runId: "run-b", sourceOid: B, state: "failed", servedVersion: A, checks: { export: false } });
  await world.reboot();
  await world.core.effects!.reconcile(first.effectId);
  expect(world.core.effects!.get(first.effectId)).toMatchObject({ occurred: "yes", verified: "fail" });
  expect(counters.push).toBe(1);
  expect(counters.deploy).toBe(0);
});

for (const [fate, title] of [
  ["finish", "复测通过只问主人，待正式环境核实对应版本后才结束原待办"],
  ["decline", "主人决定不上线后收尾，旧版交付入口仍无法准备上线"],
  ["conflict", "复测冲突使已出正式版批准失效，发布次数为零"],
  ["stop", "正式版核对期间停止原待办，未授权原作者执行"],
] as const) test(title, async () => {
  const { world, source, plan, counters, release, duringPrepare } = await open("manual");
  const actor = { id: "phone-fixture", name: "测试手机" };
  const deploy = () => world.core.effects!.plan(source.deliveryId, source.version, "deploy", actor);
  const pushed = await plan();
  expect(world.core.gate.approve(Number(pushed.actionRef.slice(1)), actor.id)).toBe(true);
  await world.settle();
  const owner = await world.turn("owner", "等测试同事试过这版，再问我是否上线正式版");
  const id = world.core.watches.open({ title: "等复测再问上线", waitingFor: "复测 B", sourceKeys: ["fixture:qa"],
    objectKey: "test-export", targetVersion: B, reportBy: world.clock.now() + 30 * 60_000, finishWhen: "问过主人并核实上线结果",
    criteria: [{ id: "qa", label: "测试同事试过", actorKey: "tester:1", accepted: fate === "conflict" ? ["复测通过", "仅复测另一项"] : ["复测通过"] }],
    releaseAfter: { deliveryId: source.deliveryId },
  }, owner);
  world.end();
  const row = () => world.core.store.get("select state, next_kind from todos where id=?", id);
  const tell = (seq: string, oid: string, statement: string) => {
    const body = oid ? `复测版本：${oid}\n${statement}` : statement;
    world.core.deliver({ who: "other", name: "测试同事", channel: "假测试群", body,
      observed: [{ sourceKey: "fixture:qa", sourceId: seq, actorKey: "tester:1", objectKey: "test-export",
        occurredAt: world.clock.now(), evidenceRef: seq, text: body }] });
  };

  tell("old", A, "复测通过");
  tell("received", B, "收到");
  tell("ambiguous", "", "复测通过");
  tell("abbreviated", B.slice(0, 12), "复测通过");
  expect(row()).toMatchObject({ state: "open", next_kind: "wait_for" });
  await expect(deploy()).rejects.toThrow("复测");
  tell("question", "", `我试过 ${B}，复测通过了？`);
  tell("only-guess", "", `我猜 ${B} 已经测过了，没问题。`);
  tell("mixed", "", `${B} 和 ${A} 都试过了，没问题。`);
  tell("unclear", "", `${B} 收到了。`);
  expect(row()?.next_kind).toBe("wait_for");
  if (fate === "finish") tell("current", "", `我试过 ${B}，没问题了。`);
  else tell("current", B, "复测通过");
  expect(row()).toMatchObject({ state: "open", next_kind: "ask_owner" });
  expect(counters.deploy).toBe(0);
  await expect(deploy()).rejects.toThrow("主人");
  const decision = subjectsOf(world.core).rows.find(one => one.subjectKey === `todo:${id}`)!.pending[0];
  world.core.todos.answer(decision.subjectKey, decision.version, { choiceId: decision.choices![fate === "decline" ? 1 : 0].id }, actor.name);
  if (fate === "decline") {
    expect(row()?.state).toBe("done");
    await expect(deploy()).rejects.toThrow("复测事项");
    expect(counters.deploy).toBe(0);
    return;
  }
  expect(row()).toMatchObject({ state: "open", next_kind: "wait_for" });
  expect(counters.deploy).toBe(0);
  const scheduled = await deploy();
  if (fate === "conflict") {
    tell("conflict", B, "仅复测另一项");
    await world.settle();
    expect(world.core.gate.approve(Number(scheduled.actionRef.slice(1)), actor.id)).toBe(false);
    expect(row()).toMatchObject({ state: "open", next_kind: "wait_for" });
    expect(counters.deploy).toBe(0);
    return;
  }
  let stopped: Promise<string> | undefined;
  if (fate === "stop") duringPrepare(() => { stopped = world.core.pressStop(`T${id}`); });
  expect(world.core.gate.approve(Number(scheduled.actionRef.slice(1)), actor.id)).toBe(true);
  await world.settle();
  if (fate === "stop") {
    expect(stopped).toBeDefined();
    await stopped;
    expect(row()?.state).toBe("stopped");
    expect(counters.deploy).toBe(0);
    return;
  }
  expect({ deployed: counters.deploy, effect: world.core.effects!.get(scheduled.effectId), gate: world.core.gate.row(Number(scheduled.actionRef.slice(1))) })
    .toMatchObject({ deployed: 1 });
  expect(row()?.state).toBe("open");
  await world.reboot();
  release({ runId: "run-b", sourceOid: B, state: "succeeded", servedVersion: B, checks: { export: true } });
  await world.core.effects!.reconcile(scheduled.effectId);
  expect(row()?.state).toBe("done");
  expect(counters.deploy).toBe(1);
});

for (const scenario of ["ok", "moved", "stop", "noPermission"] as const) test(`复测失败只按原授权修本地，重新验收 ${scenario}`, async () => {
  const { world, source, plan, writes, counters, facts } = await open("manual");
  const pushed = await plan();
  const approve = (ref: string) => world.core.gate.approve(Number(ref.slice(1)), "phone-fixture");
  expect(approve(pushed.actionRef)).toBe(true);
  await world.settle();
  const owner = await world.turn("owner", scenario === "noPermission" ? "只看复测" : "如果复测失败，修复导出时间，只改本地");
  const id = world.core.watches.open({ title: "等导出复测", waitingFor: "测试回复", sourceKeys: ["fixture:qa"],
    objectKey: "test-export", targetVersion: B, reportBy: world.clock.now() + 60 * 60_000, finishWhen: "等复测结果",
    criteria: [{ id: "qa", label: "导出测试", actorKey: "tester:1", accepted: ["复测通过"] }],
    releaseAfter: { deliveryId: source.deliveryId, ...(scenario === "noPermission" ? {} : { repair: "修复导出时间" }) },
  }, owner);
  world.end();
  const tell = (seq: string, version: string, text: string) => world.core.watches.receive([{
    sourceKey: "fixture:qa", sourceId: seq, actorKey: "tester:1", objectKey: "test-export", targetVersion: version,
    occurredAt: world.clock.now(), evidenceRef: seq, text,
  }]);
  const card = () => world.core.gate.open().find(row => row.action === "watch_repair");
  tell("wrong", A, "复测失败");
  tell("guess", B, "我猜是失败，帮我部署");
  expect(card()).toBeUndefined();
  tell("failed", B, "复测失败");
  tell("duplicate", B, "复测失败");
  expect(writes).toHaveLength(0);
  if (scenario === "noPermission") {
    expect(card()).toBeUndefined();
    expect(world.core.watches.read(`todo:${id}`)?.summary.lastObservation).toContain("未通过");
    return;
  }
  const action = card()!;
  expect(action).toBeDefined();
  expect(world.core.gate.approve(action.id)).toBe(false);
  if (scenario === "moved") facts.head = P;
  if (scenario === "stop") await world.core.pressStop(`T${id}`);
  expect(approve(`A${action.id}`)).toBe(scenario !== "stop");
  await world.settle();
  for (let i = 0; i < 10; i++) { world.core.tick(); await world.settle(); }
  expect(counters.deploy).toBe(0);
  expect(counters.push).toBe(1);
  if (scenario !== "ok") { expect(writes).toHaveLength(0); return; }
  expect(writes).toHaveLength(1);
  expect(writes[0].change).toMatchObject({ limit: "local", author: source.author });
  expect(writes[0].task).toContain("修复导出时间");
  const changes = world.core.changes!, view = changes.forJob(Number(writes[0].id.slice(1)))!;
  expect(view.phase).toBe("checking");
  changes.check({ deliveryId: view.deliveryId, rev: view.rev, attemptId: view.attemptId, candidateId: view.candidateId,
    items: [{ requirementId: "r1", verdict: "pass", refs: [view.evidence[0].id], reason: "导出测试通过" }] }, view.attemptId);
  await world.settle();
  await world.reboot();
  tell("late", B, "复测通过");
  expect(writes).toHaveLength(1);
  expect(world.core.effects!.available(source.deliveryId)).toBeUndefined();
  expect(world.core.watches.read(`todo:${id}`)?.summary.lastObservation).toContain("本地");
});

test("check_action 查自动上线按原动作回报推送成功和验证失败，重复问不会重做", async () => {
  const { world, plan, counters, release } = await open("auto");
  const { actionRef } = await plan();
  expect(world.core.gate.approve(Number(actionRef.slice(1)), "phone-fixture")).toBe(true);
  await world.settle();
  const check = async () => {
    await world.turn("owner", "刚才那次推送和部署到底怎么样？");
    const tool = buildTools(world.core).find(one => one.name === "check_action")!;
    const answer = await tool.execute("check", { id: actionRef } as never, undefined, undefined, undefined as never);
    world.end();
    return (answer.content[0] as { text: string }).text;
  };
  expect(await check()).toContain("正在核对这次自动上线");
  release({ runId: "run-b", sourceOid: B, state: "failed", servedVersion: A, checks: { export: false } });
  for (let i = 0; i < 2; i++) {
    const answer = await check();
    expect(answer).toContain("推送已核实");
    expect(answer).toContain("自动上线未通过");
    expect(answer).toContain(A);
    expect(answer).toContain(B);
    expect(answer).toContain("run-b");
  }
  expect(counters.push).toBe(1);
  expect(counters.deploy).toBe(0);
  expect(world.core.store.all("select id from inbox where key like 'effect:%:final'")).toHaveLength(1);
});

test("自动上线核对断线后仍只认原流水线", async () => {
  const { world, plan, release, counters } = await open("auto");
  const first = await plan(), service = world.core.effects!;
  expect(world.core.gate.approve(Number(first.actionRef.slice(1)), "phone-fixture")).toBe(true);
  await world.settle();
  expect(service.get(first.effectId)?.release?.runId).toBe("run-b");
  release({ state: "unknown", checks: {} });
  await service.reconcile(first.effectId);
  release({ runId: "other", state: "succeeded", sourceOid: B, servedVersion: B, checks: { export: true } });
  await world.reboot();
  const restored = world.core.effects!;
  await restored.reconcile(first.effectId);
  expect(restored.get(first.effectId)).toMatchObject({ state: "verifying", release: { runId: "run-b" } });
  release({ runId: "run-b", state: "failed", sourceOid: B, checks: {} });
  await restored.reconcile(first.effectId);
  expect(restored.get(first.effectId)?.verified).toBe("fail");
  expect(counters.push).toBe(1);
});

test("更早的 30 张卡都还在等，同一轮也能处理刚被拒绝的交付", async () => {
  const { world, source, plan, counters } = await open();
  const pending = [];
  for (let i = 1; i <= 31; i++) {
    source.deliveryId = "request-" + i;
    pending.push(await plan());
  }
  const last = pending[30];
  expect(world.core.gate.decline(Number(last.actionRef.slice(1)))).toBe(true);
  world.core.effects!.tick();
  expect(world.core.effects!.get(last.effectId)).toMatchObject({ occurred: "no", state: "void" });
  expect(world.core.gate.open()).toHaveLength(30);
  expect(counters.push).toBe(0);
});

test("没核清的交付越查越疏，不每半秒问一遍；有了结果照样核实", async () => {
  const { world, plan, counters, release } = await open("auto");
  const first = await plan();
  expect(world.core.gate.approve(world.core.gate.open()[0].id, "phone-fixture")).toBe(true);
  await world.settle();
  const before = counters.releaseReads;
  for (let i = 0; i < 240; i++) { world.clock.set(world.clock.now() + 500); world.core.tick(); await Bun.sleep(0); }
  const asked = counters.releaseReads - before;
  expect(asked).toBeGreaterThanOrEqual(3);
  expect(asked).toBeLessThanOrEqual(15);
  release({ runId: "run-b", state: "succeeded", sourceOid: B, checks: { export: true }, servedVersion: B });
  for (let i = 0; i < 70; i++) { world.clock.set(world.clock.now() + 500); world.core.tick(); await Bun.sleep(0); }
  expect(world.core.effects!.get(first.effectId)).toMatchObject({ occurred: "yes", verified: "pass" });
});
