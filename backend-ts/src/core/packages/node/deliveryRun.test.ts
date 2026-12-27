import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDeliveryRun } from "./deliveryRun.ts";
import type { EffectObservation, EffectPlan } from "../delivery/effectTypes.ts";

const A = "a".repeat(40), P = "c".repeat(40), B = "b".repeat(40);
const target = { targetKey: "e".repeat(64), displayAddress: "https://example.invalid/fixture", ref: "refs/heads/main" };
const plan: EffectPlan = {
  effectId: "effect-a", deliveryId: "delivery-a", rev: 1, attemptId: "attempt-1", candidateId: "candidate-b",
  nodeId: "local", kind: "push", cwd: "~/project", nodeJobRef: "J42", author: { jobRef: "J1", agent: "codex", thread: "author-thread" },
  repository: { root: "/fixture/project", gitDir: "/fixture/project/.git", commonDir: "/fixture/project/.git", branch: "refs/heads/main", objectFormat: "sha1" },
  oid: B, remoteName: "origin", remoteBefore: A, target, range: [B], authorRange: [B],
  profile: { projectId: 9, revision: 1, remoteName: "origin", targetKey: target.targetKey, ref: target.ref, trigger: "none" },
};
let dir: string, started: number, now: number, allowed: boolean, facts: EffectObservation;
let run: ReturnType<typeof openDeliveryRun>;
const fixture = () => openDeliveryRun({
  path: join(dir, "effects.db"), now: () => now,
  inspect: async () => facts,
  authorized: () => allowed,
  launch(_plan, finish) {
    started++;
    queueMicrotask(() => finish("作者已结束"));
    return { stop: async () => 0 };
  },
});
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "xw-effect-run-"));
  started = 0; now = 1234; allowed = true;
  facts = { target, repository: plan.repository, head: B, remoteBefore: A, range: [B], fastForward: true, strictAuthor: true };
  run = fixture();
});
afterEach(() => { run.close(); rmSync(dir, { recursive: true, force: true }); });
const start = async () => {
  const prepared = await run.prepare(plan);
  return { effectId: plan.effectId, nodeId: plan.nodeId, prepareId: prepared.prepareId, factsDigest: prepared.factsDigest, gateRef: "A4", expiresAt: now + 1000 };
};

test("P 在真正的出站范围内但不属于本次，拒绝准备", async () => {
  facts = { ...facts, range: [P, B] };
  await expect(run.prepare(plan)).rejects.toThrow("出站");
  expect(started).toBe(0);
});

test("准备后撤权、过期、目标变化都在启动前停住", async () => {
  const retry = await start();
  allowed = false;
  expect(await run.start(retry)).toMatchObject({ state: "notStarted" });
  allowed = true;
  expect(await run.start(retry)).toMatchObject({ state: "notStarted" });
  const later = { ...plan, effectId: "effect-b" };
  const next = await run.prepare(later);
  now += 35_000;
  expect(await run.start({ effectId: later.effectId, nodeId: later.nodeId, prepareId: next.prepareId, factsDigest: next.factsDigest, gateRef: "A5", expiresAt: now + 1000 }))
    .toMatchObject({ state: "notStarted" });
  const moved = { ...plan, effectId: "effect-c" };
  const again = await run.prepare(moved);
  facts = { ...facts, target: { ...target, targetKey: "f".repeat(64) } };
  expect(await run.start({ effectId: moved.effectId, nodeId: moved.nodeId, prepareId: again.prepareId, factsDigest: again.factsDigest, gateRef: "A6", expiresAt: now + 1000 }))
    .toMatchObject({ state: "notStarted" });
  expect(started).toBe(0);
});

test("并发启动、回执丢失和重启只认同一次原作者执行", async () => {
  const request = await start();
  await Promise.all([run.start(request), run.start(request), run.start(request)]);
  expect(started).toBe(1);
  run.close();
  run = fixture();
  expect(run.status(plan.effectId, plan.nodeId)).toMatchObject({ state: "ended" });
  expect(await run.start(request)).toMatchObject({ state: "ended" });
  expect(started).toBe(1);
});

test("先收到停止，迟到的开始请求到达后也不能写", async () => {
  const request = await start();
  expect(await run.stop(plan.effectId, plan.nodeId)).toMatchObject({ stopped: true });
  run.close();
  run = fixture();
  expect(await run.start(request)).toMatchObject({ stopped: true });
  expect(started).toBe(0);
});
