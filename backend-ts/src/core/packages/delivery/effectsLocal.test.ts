import { oldApprovals } from "./legacyDispatchFixture.ts";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Devices } from "../../app/devices.ts";
import { Door } from "../../app/door.ts";
import { bench, type Bench } from "../../exam/bench.ts";
import type { Coder } from "../code.ts";
import { openHands } from "../node/hands.ts";
import { Nodes } from "../node/nodes.ts";
import { readRemoteFacts } from "../node/remoteFacts.ts";
import { LegacyProjects as Projects } from "../projects/legacyReleaseFixture.ts";
import { startNode } from "../node/node.ts";
import { subjectVersion } from "../../subjects.ts";
import type { Mail } from "../../inbox.ts";
import { fauxAssistantMessage as say } from "@earendil-works/pi-ai";
import { fauxBrain } from "../../exam/faux.ts";

let dir = "", lab: Bench | undefined, door: Door | undefined, nodes: Nodes | undefined, projects: Projects | undefined;
let remoteNode: Awaited<ReturnType<typeof startNode>> | undefined;
afterEach(async () => {
  await remoteNode?.stop(); remoteNode = undefined;
  door?.close(); lab?.dispose(); nodes?.close(); projects?.close();
  lab = door = nodes = projects = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

for (const [machine, revoke, extend, automatic, deployExisting, escaped, claude, unread] of [
  ["本机", false, false, false, false], ["假交付节点", false, false, false, false], ["假交付节点", true, false, false, false],
  ["本机", false, true, false, false], ["本机", false, false, true, false], ["本机", false, true, false, true], ["本机", false, false, false, false, true],
  ["本机", false, false, true, false, false, false, true],
  ["本机", false, false, false, false, false, true], ["假交付节点", false, false, false, false, false, true], ["假交付节点", true, false, false, false, false, true],
] as const) test(
  claude ? `${machine}：Claude 做的也能推，点头以后才动，${revoke ? "撤掉手机就一次也不推" : "只推一次"}` : escaped ? "编辑器提前碰了远端，取证时说明变化并停下交付" : deployExisting ? "只上线已经在目标远端的验收版，独立核实后没有另推一次" :
    unread ? "主人的原话模型还没读到，不开工也不推，一直按住" : automatic ? "配对设备一次交代当前仓库只推，验收通过后无需再点一次" : extend ? "先本地交付后再要求推送，同一交付另立新版本并重新过关" : revoke ? "节点接回原作者前撤掉批准手机，实际推送仍为零"
    : `${machine}：配对手机点了以后，只有原作者续接推到假远端，核对实际分支后才算好`, async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "xw-local-effect-")));
  const repo = join(dir, "repo"), far = join(dir, "bare.git"), hub = join(dir, "hub");
  mkdirSync(repo);
  const git = (cwd: string, ...args: string[]) => {
    const got = Bun.spawnSync(["git", ...args], { cwd, stderr: "pipe" });
    if (got.exitCode) throw new Error(got.stderr.toString());
    return got.stdout.toString().trim();
  };
  git(dir, "init", "-q", "--bare", far);
  git(repo, "init", "-qb", "main");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", "fixture@example.invalid");
  writeFileSync(join(repo, "export.md"), "没定义时间单位\n");
  git(repo, "add", "export.md");
  git(repo, "commit", "-qm", "A");
  const ref = "refs/heads/main", a = git(repo, "rev-parse", "HEAD");
  git(repo, "remote", "add", "origin", far);
  git(repo, "push", "origin", ref);
  let edits = 0, pushes = 0, deployed = "";
  const waiting = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const coder: Coder = { id: claude ? "claude" : "codex", name: "Fixture", strictResume: !claude, run(job) {
    if (job.prompt.includes("这次唯一批准的操作")) {
      expect(job.requireExistingSession).toBe(claude ? undefined : true);
      if (claude) expect(job.whole).toContain("这次唯一批准的操作");
      expect(job.thread).toBe("author-of-export");
      expect(job.cwd).toBe(repo);
      const current = git(repo, "rev-parse", "HEAD");
      expect(job.prompt).toContain(current);
      if (!deployExisting) expect(job.prompt).toContain(ref);
      waiting.resolve();
      return { done: (revoke ? release.promise : Bun.sleep(120)).then(async () => {
        await job.beforeContinuation?.();
        if (deployExisting) {
          expect(job.prompt).toContain("dev");
          deployed = current;
        } else {
          git(repo, "push", "origin", `${current}:${ref}`);
          pushes++;
        }
        job.step({ said: "返回了" });
      }), stop: async () => true };
    } else {
      edits++;
      writeFileSync(join(repo, "export.md"), "时间单位是秒\n");
      git(repo, "add", "export.md");
      git(repo, "commit", "-qm", "B");
      if (escaped) git(repo, "push", "origin", ref);
      job.step({ thread: "author-of-export", ran: { command: "bun test export.test.ts", code: 0 }, said: `测试通过\n提交：${git(repo, "rev-parse", "HEAD")}` });
    }
    return { done: Promise.resolve(), stop: async () => true };
  } };
  const onHub = machine === "本机";
  const verifier = Object.assign(async (_verify: unknown, _environment: unknown, sha: string) => ({
    runId: "fake-build", sourceOid: sha, state: deployed ? "succeeded" as const : "pending" as const, servedVersion: deployed, checks: { export: !!deployed },
  }), { configured: true, supports: () => true });
  const hands = await openHands({ dir: hub, home: dir, now: () => lab?.clock.now() ?? Date.now(), rules: () => ({}), coders: () => onHub ? [coder] : [], isolate: async () => false,
    ...(deployExisting ? { releaseVerifier: verifier } : {}),
    remoteFixture: path => path === far });
  const found = await readRemoteFacts({ nodeId: "local", cwd: "~/repo", block: [], ref, remoteName: "origin", oid: a, resolveOnly: true },
    { inspect: input => hands.inspectTarget(input, () => undefined), fixture: path => path === far });
  if (!found.ok) throw new Error("没有识别出假远端");
  const devices = new Devices(hub, { now: Date.now }), pairs = projects = new Projects(hub, { now: Date.now, here: "本机", reserved: () => [] });
  pairs.report(machine, dir, [{ path: repo, remote: null, usedAt: Date.now() }], []);
  const releaseProfile = pairs.setReleaseProfile(pairs.all()[0].id, { remoteName: "origin", targetKey: found.target.targetKey, ref,
    ...(deployExisting ? { trigger: "manual", environment: "dev", build: { paths: ["export.md"] }, verify: { adapter: "version-json", resource: "fixture", checks: ["export"] } } : { trigger: "none" }),
  }, "fixture");
  const there = nodes = new Nodes({ dir: hub, hands, devices, projects: () => pairs, rules: () => ({}), used() {}, changed() {} });
  let opened: Bench;
  // 主人在手机上说的那句，要主脑真读到了才放开自动推送。
  const main = automatic && !unread ? await fauxBrain([say("好，修好就推")]) : undefined;
  opened = lab = await bench({ ...(main ? { brain: main.brain } : {}), packages: there.packages(), review: there, changes: there,
    effects: there.effectOptions(id => opened.core.changes?.effectSource(id)) });
  oldApprovals(opened.core);
  door = new Door({ core: opened.core, devices, nodes, port: 0, agents: () => ({ agents: [] }), skew: () => 0, used() {}, seen() {},
    press: { card() { throw new Error("普通卡的批准不能代替交付批准"); }, cancel() {}, stop: async () => "" }, changed() {} });
  const { token, device } = devices.add("测试手机", "phone");
  if (deployExisting) expect(pairs.acknowledgeReleaseRisk(releaseProfile, device.id)).toBe(true);
  const nodeToken = onHub ? undefined : devices.add(machine, "node").token;
  door.refresh();
  const post = (path: string, value: unknown) => {
    const body = JSON.stringify(value);
    return fetch(`http://127.0.0.1:${new URL(door!.url!).port}/api/app/${path}`, {
      method: "POST", body, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) },
    });
  };
  const wait = async (check: () => boolean) => {
    const end = Date.now() + 6000;
    while (!check()) { if (Date.now() > end) throw new Error("等不到这次交付"); opened.core.tick(); await Bun.sleep(20); }
  };
  if (nodeToken) {
    remoteNode = await startNode({ dir: join(dir, "node"), home: dir, hub: `http://127.0.0.1:${new URL(door.url!).port}`, token: nodeToken,
      coders: () => [coder], isolate: async () => false, remoteFixture: path => path === far, log() {} });
    await wait(() => there.ready(machine));
    expect(await there.resolveReleaseTarget(pairs.all()[0].id, "origin")).toEqual(found.target);
  }
  const task = extend ? "修复导出说明；验收：检查导出时间测试" : "修复导出说明；验收：检查导出时间测试；推上去";
  const words = automatic ? `在 ${repo} 修复导出说明，测试通过修好就推 origin/main，不用再问我。` : task;
  if (automatic) {
    expect((await post("messages", { text: words })).status).toBe(200);
    await opened.core.idle();
    expect(opened.core.inbox.ownerUnread()).toBe(!!unread);
  }
  const turn = await opened.turn("owner", words);
  if (automatic) turn.mails = opened.core.store.all<Mail>("select * from inbox where key like 'app:%' and body=?", words);
  opened.core.gate.request("job_code", { project: repo, machine, task, ...(extend ? {} : { then: "push" }) }, turn);
  opened.end();
  await opened.pass(6);
  if (unread) {
    await opened.pass(60);
    expect(opened.core.gate.row(1)).toMatchObject({ action: "job_code", state: "counting", held: 1 });
    expect([edits, pushes, git(far, "rev-parse", ref)]).toEqual([0, 0, a]);
    return;
  }
  if (escaped) {
    await wait(() => opened.core.changes!.forJob(1)?.phase === "blocked");
    expect(opened.core.changes!.forJob(1)?.reason).toContain("远端分支");
    expect(opened.core.gate.open().some(row => row.action === "delivery_effect")).toBe(false);
    expect(git(far, "rev-parse", ref)).toBe(git(repo, "rev-parse", "HEAD"));
    return;
  }
  await wait(() => opened.core.changes!.forJob(1)?.phase === "checking");
  const change = opened.core.changes!.forJob(1)!;
  opened.core.changes!.check({
    deliveryId: change.deliveryId, rev: change.rev, candidateId: change.candidateId!, attemptId: change.attemptId,
    items: [{ requirementId: "r1", verdict: "pass", reason: "导出测试已覆盖时间单位", refs: [change.evidence[0].id] }],
  }, change.attemptId);
  await wait(() => opened.core.changes!.forJob(1)?.phase === (extend ? "delivered" : "ready"));
  if (automatic) {
    await wait(() => opened.core.gate.open().some(row => row.action === "delivery_effect" && row.state === "counting" && row.due_at !== null));
    expect(git(far, "rev-parse", ref)).toBe(a);
    expect(opened.core.gate.open().filter(row => row.action === "delivery_effect" && row.state === "card")).toHaveLength(0);
    await opened.pass(6);
    await wait(() => opened.core.changes!.forJob(1)?.phase === "delivered");
    expect(pushes).toBe(1);
    expect(git(far, "rev-parse", ref)).toBe(git(repo, "rev-parse", "HEAD"));
    return;
  }
  const local = opened.core.changes!.forJob(1)!;
  const version = subjectVersion([change.deliveryId, local.rev, local.version]);
  if (deployExisting) {
    const candidate = git(repo, "rev-parse", "HEAD");
    git(repo, "push", "origin", `${candidate}:${ref}`);
    const ask = await post("subject", { op: "prepareEffect", subjectKey: `delivery:${change.deliveryId}`, version, requestId: "deploy-preexisting", kind: "deploy" });
    expect(ask.status).toBe(200);
    const { result } = await ask.json() as { result: { effectId: string; actionRef: string } };
    const action = opened.core.gate.row(Number(result.actionRef.slice(1)));
    expect(opened.core.gate.preview(action)).toContain("dev");
    expect((await post(`cards/${result.actionRef}/decision`, { decision: "approve", expected_updated_at: new Date(action.updated_at).toISOString() })).status).toBe(200);
    await wait(() => opened.core.effects!.get(result.effectId)?.verified === "pass");
    expect(deployed).toBe(candidate);
    expect(pushes).toBe(0);
    expect(git(far, "rev-parse", ref)).toBe(candidate);
    return;
  }
  const getFeed = () => fetch(`http://127.0.0.1:${new URL(door!.url!).port}/api/app/feed`, { headers: { authorization: `Bearer ${token}` } })
    .then(answer => answer.json() as Promise<{ items: Array<{ card?: { id: string; updated_at: string; intent?: string; choices?: Array<{ id: string }> } }> }>);
  if (!extend) {
    const before = await getFeed();
    let ready = before.items.find(one => one.card?.intent === "delivery_ready")?.card;
    if (onHub) {
      const hidden = opened.core.snoozes.options(ready!.id)?.decision;
      expect(hidden?.subjectKey).toBe(`delivery:${change.deliveryId}:prepare`);
      const earlier = ready!;
      const item = opened.core.snoozes.change(hidden!.subjectKey, hidden!.version, opened.clock.now() + 60_000);
      expect((await getFeed()).items.some(one => one.card?.intent === "delivery_ready")).toBe(false);
      opened.core.snoozes.change(item.subjectKey, item.version, null);
      ready = (await getFeed()).items.find(one => one.card?.intent === "delivery_ready")?.card;
      expect(ready!.id).not.toBe(earlier.id);
      expect((await post(`cards/${earlier.id}/decision`, { decision: "approve", choice_id: "push", expected_updated_at: earlier.updated_at })).status).toBe(409);
      expect(pushes).toBe(0);
    }
    expect(ready?.choices?.map(one => one.id)).toEqual(["push"]);
    expect((await post(`cards/${ready!.id}/decision`, { decision: "approve", choice_id: "deploy", expected_updated_at: ready!.updated_at })).status).toBe(409);
    expect((await post(`cards/${ready!.id}/decision`, { decision: "approve", choice_id: "push", expected_updated_at: ready!.updated_at })).status).toBe(200);
  } else {
    const optional = (await getFeed()).items.find(one => one.card?.intent === "delivery_next")!.card!;
    expect((await post(`cards/${optional.id}/decision`, { decision: "approve", expected_updated_at: optional.updated_at })).status).toBe(200);
  }
  expect(git(far, "rev-parse", ref)).toBe(a);
  const prepared = await post("subject", { op: "prepareEffect", subjectKey: `delivery:${change.deliveryId}`, version, requestId: "prepare-fixture-1", kind: "push" });
  expect(prepared.status).toBe(200);
  const { result } = await prepared.json() as { result: { effectId: string; actionRef: string } };
  expect(git(far, "rev-parse", ref)).toBe(a);
  if (extend) {
    expect(opened.core.changes!.forJob(1)).toMatchObject({ rev: local.rev + 1, deliveryId: change.deliveryId });
    expect(opened.core.changes!.forJob(1)!.attemptId).not.toBe(local.attemptId);
    expect(opened.core.changes!.forJob(1)!.candidateId).not.toBe(local.candidateId);
  }
  const feed = await getFeed();
  expect(feed.items.some(one => one.card?.intent === "delivery_ready")).toBe(false);
  const card = feed.items.find(one => one.card?.id === result.actionRef)!.card!;
  expect((await post(`cards/${card.id}/decision`, { decision: "approve", expected_updated_at: card.updated_at })).status).toBe(200);
  if (revoke) {
    await waiting.promise;
    devices.remove(device.id);
    door.refresh();
    release.resolve();
    await wait(() => opened.core.effects!.get(result.effectId)?.state === "notStarted");
    expect([edits, pushes]).toEqual([1, 0]);
    expect(git(far, "rev-parse", ref)).toBe(a);
    return;
  }
  await wait(() => opened.core.effects!.get(result.effectId)?.verified === "pass");
  expect([edits, pushes]).toEqual([1, 1]);
  expect(git(far, "rev-parse", ref)).toBe(git(repo, "rev-parse", "HEAD"));
}, 20_000);
