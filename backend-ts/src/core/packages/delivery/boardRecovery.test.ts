import { oldApprovals } from "./legacyDispatchFixture.ts";
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { Type } from "typebox";
import { Core } from "../../core.ts";
import { bench, type Bench } from "../../exam/bench.ts";
import { issuesPackage, type Board } from "../issues/issues.ts";
import type { HandoverFields } from "../node/handover.ts";
import type { ReleaseProfile } from "./effectTypes.ts";
import { fakeHandover } from "./handoverFixture.ts";

const a = "a".repeat(40), b = "b".repeat(40), ref = "refs/heads/main";
const repository = { root: "/fixture", gitDir: "/fixture/.git", commonDir: "/fixture/.git", branch: ref, objectFormat: "sha1" as const };
const target = { targetKey: "c".repeat(64), displayAddress: "测试仓库", ref };
const basic: ReleaseProfile = { projectId: 1, revision: 1, remoteName: "origin", targetKey: target.targetKey, ref, trigger: "none" };
const actor = { id: "phone", name: "测试手机" };
let world: Bench;
afterEach(() => world?.dispose());

async function ready(manual = false) {
  const profile: ReleaseProfile = manual ? { ...basic, trigger: "manual", environment: "dev", riskAcknowledged: true,
    verify: { adapter: "fixture", resource: "dev", checks: ["export"] }, build: { paths: ["export.txt"] } } : basic;
  let head = a, pushes = 0;
  const preparing = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const look = (fields?: HandoverFields) => fakeHandover(repository, [{ oid: a }, ...(head === b ? [{ oid: b, subject: "改导出时间", paths: ["export.txt"] }] : [])], fields);
  world = await bench({
    packages: [{ id: "fake", actions: [], workers: [{
      name: "code", level: "change", params: Type.Object({}), description: "假执行器",
      start(job) {
        head = b;
        job.progress("改导出时间");
        job.observe!({ agent: "codex", thread: "author", ran: { command: "bun test export.test.ts", code: 0 } });
        job.finish(true, `改完了\n提交：${b}`);
        return { stop: async () => 0 };
      },
    }] }],
    changes: {
      changeTarget: () => ({ nodeId: "local", cwd: "~/repo" }), changePreflight: async () => ({ profile, remoteBefore: a }), changeHandover: async (_target, fields) => look(fields),
      inspectTarget: async ask => {
        const base = { ok: true as const, v: 1 as const, nodeId: "local", probeId: "fixture", observedAt: 1 };
        const facts = { ...repository, head };
        return (ask as { kind: string }).kind === "candidate"
          ? { ...base, kind: "candidate", facts: { ...facts, scope: ["export.txt"], oid: b, parents: [a], tree: b, files: [], missingPaths: [] } }
          : { ...base, kind: "local", facts: { ...facts, recent: [], dirty: [], hasRemote: true } };
      },
    },
    effects: {
      source: id => world.core.changes?.effectSource(id), profile: () => profile, trusted: id => id === actor.id,
      facts: async () => ({ repository, target, head, range: [b], authorRange: [b], strictAuthor: true, fastForward: true, remoteBefore: pushes ? b : a }),
      look: async (_source, fields) => look(fields),
      prepare: async () => {
        preparing.resolve();
        await resume.promise;
        return { prepareId: "fake", factsDigest: "fake", expiresAt: world.clock.now() + 20_000 };
      },
      start: async (ask, allow) => {
        if (!allow()) throw new Error("已取消");
        pushes++;
        return { effectId: ask.effectId, nodeId: ask.nodeId, state: "ended", observedAt: 1 };
      },
      status: async (effectId, nodeId) => ({ effectId, nodeId, state: "unknown", observedAt: 1 }),
      stop: async (effectId, nodeId) => ({ effectId, nodeId, state: "notStarted", observedAt: 1, stopped: true }),
    },
  });
  const { core } = world, changes = core.changes!, effects = core.effects!;
  oldApprovals(core);
  const board = issuesPackage({ dir: join(world.dir, "issues"), now: () => world.clock.now(), home: () => world.dir, own: () => undefined });
  core.plug(board);
  const page = board.page!, card = () => (page.view() as Board).issues.find(one => one.id === 1)!;
  const drain = async () => { for (let i = 0; i < 6; i++) { core.tick(); await Bun.sleep(0); } };
  await board.outside!({ act: "create", by: "假同事", issues: [{ key: "export", title: "改时间", project: "~/repo",
    body: "修复导出时间" + (manual ? "，问我再上线" : "") + "\n## 验收标准\n- 通过导出测试", then: manual ? "deploy" : "push" }] }, "本机");
  await page.press({ act: "move", issues: [1], to: "queued" });
  await world.pass(6);
  await drain();
  const view = changes.forJob(1)!;
  changes.check({ deliveryId: view.deliveryId, rev: view.rev, candidateId: view.candidateId!, attemptId: view.attemptId,
    items: [{ requirementId: "r1", verdict: "pass", refs: [view.evidence[0].id], reason: "单位测试通过" }] }, view.attemptId);
  await drain();
  const source = changes.effectSource(view.deliveryId)!;
  expect(changes.forJob(1)?.phase).toBe("ready");
  return { core, page, card, effects, changes, source, preparing, resume, drain, pushes: () => pushes,
    plan: () => effects.plan(source.deliveryId, source.version, "push", actor) };
}

test("已验收、等推送时重启，实例构造完成才能调用查交付的回调", async () => {
  const { core, source } = await ready();
  core.close();
  const restored: Core = new Core({ ...core.options, effects: { ...core.options.effects!,
    source: id => restored.changes?.effectSource(id) } });
  try {
    restored.tick();
    expect(restored.changes?.forJob(1)?.deliveryId).toBe(source.deliveryId);
    expect(restored.changes?.forJob(1)?.phase).toBe("ready");
  } finally { restored.close(); }
});

for (const to of ["cancelled", "triage"] as const) test("交付准备中主人把 Issue 挪到 " + to + "，不再推送", async () => {
  const { core, page, card, plan, effects, changes, preparing, resume, drain, pushes } = await ready();
  const action = await plan();
  expect(core.gate.approve(Number(action.actionRef.slice(1)), actor.id)).toBe(true);
  await preparing.promise;
  try { await page.press({ act: "move", issues: [1], to }); } finally { resume.resolve(); }
  await world.settle();
  await drain();
  expect(card().status).toBe(to);
  expect(pushes()).toBe(0);
  expect(changes.forJob(1)?.phase).toBe("stopped");
  expect(effects.get(action.effectId)?.occurred).toBe("no");
  await expect(plan()).rejects.toThrow();
});

test("拒绝推送后原操作永不重发，不挡住下一单，明确重试必须重新点头", async () => {
  const { core, page, card, plan, effects, source, drain, pushes } = await ready();
  const first = await plan();
  expect(core.gate.decline(Number(first.actionRef.slice(1)))).toBe(true);
  await drain();
  expect(effects.get(first.effectId)?.occurred).toBe("no");
  expect(card().status).toBe("needs_user");
  await expect(plan()).rejects.toThrow();
  const next = effects.optionalDelivery(source.deliveryId);
  expect(next?.kinds).toEqual(["push"]);
  const retry = await effects.plan(source.deliveryId, next!.version, "push", actor);
  expect(retry.effectId).not.toBe(first.effectId);
  expect(core.gate.row(Number(retry.actionRef.slice(1))).state).toBe("card");
  expect(core.gate.decline(Number(retry.actionRef.slice(1)))).toBe(true);
  await drain();
  expect(effects.optionalDelivery(source.deliveryId)?.kinds).toEqual(["push"]);
  await page.press({ act: "create", project: "~/repo", goal: "处理第二个问题", queue: true });
  await world.pass(6);
  await drain();
  expect((page.view() as Board).issues.find(one => one.id === 2)?.job).toBeTruthy();
  expect(pushes()).toBe(0);
});

test("推送被拒再申请后仍要单独问过主人才能上线，不能改用长期授权", async () => {
  const { core, source, effects, plan, resume, drain, pushes } = await ready(true);
  expect(source.askBeforeShip).toBe(true);
  const scope = await effects.draftScope(source.deliveryId, source.version, "deploy", { times: 3, period: "week", until: "2027-04-01" }, actor.name);
  expect(core.gate.approve(Number(scope.actionRef.slice(1)), actor.id)).toBe(true);
  const first = await plan();
  core.gate.decline(Number(first.actionRef.slice(1)));
  await drain();
  const offer = effects.optionalDelivery(source.deliveryId)!;
  expect(offer.kinds).toEqual(["push"]);
  const retry = await effects.plan(source.deliveryId, offer.version, "push", actor);
  resume.resolve();
  expect(core.gate.approve(Number(retry.actionRef.slice(1)), actor.id)).toBe(true);
  await world.settle();
  await drain();
  expect(pushes()).toBe(1);
  const next = effects.available(source.deliveryId, actor.id)!;
  expect(next.kinds.map(one => one.kind)).toEqual(["deploy"]);
  expect(next.kinds[0].scopes).toEqual([]);
  await expect(effects.plan(source.deliveryId, next.source.version, "deploy", actor, scope.actionRef)).rejects.toThrow("单独确认");
  expect(pushes()).toBe(1);
});

test("升级前断线落在等你的那张单，重新接到同一任务后继续核实；主人改过的不动", async () => {
  const { Book } = await import("../issues/book.ts");
  world = await bench();
  const book = new Book(join(world.dir, "issues"), () => world.clock.now(), () => world.dir);
  const tickets = book.create(["旧单", "本人处理的单"].map(title => ({ title, body: "修复导出\n## 验收标准\n- 时间正确", project: "~/repo" })),
    { by: "主人", machine: "本机" });
  for (const ticket of tickets) {
    const deliveryId = "delivery-" + ticket.id, job = "J" + ticket.id;
    const reason = "原电脑还没回改动结果";
    book.set(ticket.id, { status: "needs_user", deliveryId, deliveryVersion: 3, job, act: "A1", note: ticket.id === 1 ? reason : "等我看" });
    const live = book.get(ticket.id);
    const current = { deliveryId, rev: 1, version: 3, phase: "unknown", reason, reconnecting: true, jobRef: job,
      issue: { id: ticket.id, rev: ticket.rev, act: "A1" } };
    book.syncDelivery(live, current);
  }
  expect(book.get(1).status).toBe("doing");
  expect(book.get(2).status).toBe("needs_user");
});
