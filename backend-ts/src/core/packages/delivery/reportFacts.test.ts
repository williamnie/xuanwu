import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "../../exam/bench.ts";
import { fakeHandover } from "./handoverFixture.ts";
import type { ReleaseObservation } from "./effectTypes.ts";
import { reportFacts } from "./reportFacts.ts";

const base = "a".repeat(40), oid = "b".repeat(40), tip = "c".repeat(40);
const target = { nodeId: "fixture", cwd: "/private/project" };
const repo = { root: target.cwd, commonDir: target.cwd + "/.git", gitDir: target.cwd + "/.git", objectFormat: "sha1" as const, branch: "refs/heads/main" };
const profile = { targetKey: "key", remoteName: "upstream", ref: repo.branch, trigger: "manual", environment: "dev", verify: { checks: ["page"] } };
let lab: Bench | undefined;
afterEach(() => { lab?.dispose(); lab = undefined; });

async function fixture(legacy = false) {
  const reads: unknown[] = [];
  const never = (): never => { throw new Error("汇报不允许执行交付"); };
  const remote = { key: "key", head: tip as string | null, address: "https://private.invalid", unavailable: false };
  const chain = { otherRepo: false, offline: false };
  const release: ReleaseObservation = { sourceOid: oid, state: "succeeded", runId: "run", servedVersion: oid, checks: { page: true } };
  const { core } = lab = await bench({
    changes: {
      changeTarget: never, inspectTarget: never,
      async changeRemote(where, facts, key) {
        reads.push([where, facts.head, key]);
        if (remote.unavailable) throw new Error("private-error");
        return remote;
      },
      async changeHandover(where, fields) {
        reads.push([where, fields]);
        if (chain.offline) return { ok: false, reason: "offline" };
        return fakeHandover(chain.otherRepo ? { ...repo, commonDir: "/other" } : repo, [base, oid, tip].map(oid => ({ oid })), fields);
      },
    },
    effects: legacy ? {
      trusted: never, profile: never, source: never, look: never, prepare: never, start: never, status: never, stop: never,
      async facts(source, config, mode) {
        reads.push([source.oid, config.remoteName, mode]);
        return { target: { targetKey: config.targetKey, ref: config.ref, displayAddress: "private" }, repository: repo,
          head: oid, remoteBefore: oid, strictAuthor: true, range: [], authorRange: [], fastForward: true };
      },
      async release(plan) { reads.push(plan.effectId); return release; },
    } : undefined,
  });
  const { store } = core;
  const link = { delivery_id: "d", rev: 1, attempt_id: "a", candidate_id: "c" };
  const request = { source: "issue", task: "私有资料", target, from: {}, limit: "commit", dispatch: legacy ? undefined : "local" };
  const candidate = { ...repo, head: oid, hasRemote: true, paths: ["/private/export.txt"], commits: [{ oid, subject: "不该披露", paths: [] }] };
  const verdict = { items: [{ requirementId: "r1", verdict: "pass", reason: "private" }] };
  store.insert("deliveries", { ...link, job_id: 3, source_key: "change:issue:1", kind: "change", phase: "delivered", version: 4,
    request_json: JSON.stringify(request), outcome_json: JSON.stringify(verdict), reason: "没推，private", created_at: 1, updated_at: 2 });
  store.insert("delivery_attempts", { ...link, job_ref: "J3", node_id: target.nodeId, state: "done", created_at: 1, updated_at: 2,
    baseline_json: JSON.stringify({ ...repo, head: base, remoteKey: legacy ? undefined : "key" }), profile_json: legacy ? JSON.stringify({ profile }) : null });
  store.insert("delivery_candidates", { ...link, snapshot_json: JSON.stringify(candidate), created_at: 1 });
  if (legacy) {
    const plan = { ...target, effectId: "e", kind: "deploy", deliveryId: "d", rev: 1, candidateId: "c", attemptId: "a",
      target: { targetKey: profile.targetKey, ref: repo.branch }, repository: repo, oid, profile };
    store.insert("delivery_effects", { delivery_id: "d", candidate_id: "c", rev: 1, effect_id: "e", kind: "deploy", state: "confirmed",
      occurred: "yes", verified: "pass", plan_json: JSON.stringify(plan), source_json: JSON.stringify(plan),
      release_json: JSON.stringify(release), created_at: 2, updated_at: 3 });
  }
  return { core, reads, remote, chain, candidate, verdict, request, release };
}

test("收活时还没推，汇报时远端已有更新提交，按原电脑、原仓库和祖先关系核实，不触发写入", async () => {
  const { core, reads } = await fixture();
  const count = () => core.store.get("select total_changes() n")!.n, before = count();
  const text = await reportFacts(core, "J3");
  expect(text).toContain("远端已包含");
  expect(text).toContain(oid.slice(0, 7));
  expect(text).toContain("验收");
  expect(text).toContain("当前线上版本未核实");
  expect(text).not.toMatch(/private|没推|不该披露|私有资料|已上线/);
  expect(reads).toEqual([[target, oid, "key"], [target, { base: oid, tip }]]);
  expect(count()).toBe(before);
});

test("同一提交只查一次。远端不含、仓库被替换、离线或地址变化，不冒报推送成功", async () => {
  const { core, reads, remote, chain } = await fixture();
  remote.head = oid;
  expect(await reportFacts(core, "J3")).toContain("远端已包含");
  expect(reads).toHaveLength(1);
  remote.head = base;
  expect(await reportFacts(core, "J3")).toContain("当前远端分支不含");
  remote.head = tip;
  chain.otherRepo = true;
  expect(await reportFacts(core, "J3")).toContain("远端未核实");
  chain.otherRepo = false;
  chain.offline = true;
  expect(await reportFacts(core, "J3")).toContain("远端未核实");
  remote.key = "changed";
  chain.offline = false;
  expect(await reportFacts(core, "J3")).toContain("远端未核实");
  remote.unavailable = true;
  expect(await reportFacts(core, "J3")).not.toMatch(/private|已包含/);
});

test("无新提交不能把旧 HEAD 算作本次已推，普通任务和已取消的汇报不发请求", async () => {
  const { core, reads, candidate } = await fixture();
  expect(await reportFacts(core, "J2")).toBe("");
  expect(await reportFacts(core, "J3", AbortSignal.abort())).toBe("");
  core.store.run("update delivery_candidates set snapshot_json=?", JSON.stringify({ ...candidate, head: base, commits: [] }));
  const text = await reportFacts(core, "J3");
  expect(text).toContain("没有核实到本次提交");
  expect(text).not.toContain(base.slice(0, 7));
  expect(reads).toEqual([]);
});

test("原卡只做复核时，前几轮的已推提交不作为本轮外发结果", async () => {
  const { core, reads } = await fixture();
  core.store.run("update delivery_attempts set baseline_json=?", JSON.stringify({
    ...repo, head: tip, seen: [oid, tip], own: [oid], remoteKey: "key", remoteBefore: tip,
  }));
  const text = await reportFacts(core, "J3");
  expect(text).toContain("没有核实到本次提交");
  expect(text).not.toContain("远端已包含");
  expect(reads).toEqual([]);
});

test("验收保留未验证项和复查限制，直派时的上线结论不当作当前线上版本", async () => {
  const { core, request } = await fixture();
  core.store.run("update deliveries set request_json=?, outcome_json=?", JSON.stringify({ ...request, dispatch: "deploy" }),
    JSON.stringify({ live: true, items: [{ requirementId: "r1", verdict: "unknown", reason: "private" }], notes: ["私有资料"] }));
  const text = await reportFacts(core, "J3");
  expect(text).toContain("1 项未核实");
  expect(text).toContain("复查");
  expect(text).toContain("验收时");
  expect(text).toContain("当前线上版本未核实");
  expect(text).not.toMatch(/private|私有资料/);
});

test("旧交付需匹配原部署、当前服务版本和所有验证项，不能照抄上次的成功记录", async () => {
  const { core, release, reads } = await fixture(true);
  expect(await reportFacts(core, "J3")).toContain("当前线上版本已核实");
  expect(reads).toEqual([[oid, "upstream", "verify"], "e"]);
  release.servedVersion = tip;
  expect(await reportFacts(core, "J3")).toContain("当前线上版本未核实");
  release.servedVersion = oid;
  release.checks.page = false;
  expect(await reportFacts(core, "J3")).toContain("当前线上版本未核实");
  release.checks.page = true;
  release.runId = "unrelated";
  expect(await reportFacts(core, "J3")).toContain("当前线上版本未核实");
  core.store.run("update delivery_effects set rev=2");
  release.runId = "run";
  expect(await reportFacts(core, "J3")).toContain("当前线上版本未核实");
});

test("异步查远端时取消，忽略迟到版本且不再向执行机查祖先", async () => {
  const { core, reads } = await fixture();
  const controller = new AbortController();
  const pending = reportFacts(core, "J3", controller.signal);
  controller.abort();
  expect(await pending).toBe("");
  expect(reads).toHaveLength(1);
});

test("旧版本交付已核实上线但这次查不到，只描述当时的记录；缺少提交归属时不重复确认", async () => {
  const { core, release, candidate } = await fixture(true);
  release.state = "unknown";
  const history = await reportFacts(core, "J3");
  expect(history).toContain("曾核实该版本上线");
  expect(history).toContain("当前线上版本未核实");
  core.store.run("update delivery_candidates set snapshot_json=?", JSON.stringify({ ...candidate, commits: undefined }));
  expect(await reportFacts(core, "J3")).toContain("曾核实该版本上线");
});

test("旧式本地交付只认开工时登记的远端，不能用新地址的同名分支冒充", async () => {
  const { core } = await fixture(true);
  core.store.run("delete from delivery_effects");
  const current = { ...profile, trigger: "manual" as const, projectId: 1, revision: 1, verify: undefined };
  core.options.changes!.changePreflight = async () => ({ profile: current, remoteBefore: oid });
  expect(await reportFacts(core, "J3")).toContain("远端已包含");
  current.targetKey = "other";
  expect(await reportFacts(core, "J3")).toContain("远端未核实");
});

test("核对受限于当前分支，不能把其他分支上的提交视为已推到指定目标", async () => {
  const { core, request } = await fixture();
  core.store.run("update deliveries set request_json=?", JSON.stringify({ ...request, dispatch: "push", original: "请推送到 origin/production" }));
  const text = await reportFacts(core, "J3");
  expect(text).toContain("production");
  expect(text).toContain("未核实");
  expect(text).not.toContain("远端已包含");
});
