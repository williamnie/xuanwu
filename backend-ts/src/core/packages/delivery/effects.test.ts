import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "../../exam/bench.ts";
import { subjectsOf } from "../../subjects.ts";
import type { EffectObservation, EffectPlan, EffectSource, ReleaseObservation, ReleaseProfile } from "./effectTypes.ts";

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
  const world: Bench = lab = await bench({
    packages: [{ id: "release-fixture", actions: [], watchSources: () => [{ key: "fixture:qa", label: "假测试群", actors: [{ key: "tester:1", label: "测试同事" }] }] }],
    effects: {
      source: id => id === source.deliveryId ? source : undefined,
      profile: () => profile,
      trusted: id => id === "phone-fixture" && counters.trusted,
      facts: async () => facts,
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
  return { world, plan, facts, source, profile, counters, release(got: ReleaseObservation) { release = got; }, duringPrepare(work: () => void) { preparing = work; } };
}

test("有额外出站提交就不出批准卡", async () => {
  const { world, plan, facts, counters } = await open();
  facts.range = [P, B];
  await expect(plan()).rejects.toThrow("出站");
  expect(world.core.gate.open()).toHaveLength(0);
  expect(counters.push).toBe(0);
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
  tell("current", B, "复测通过");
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
