import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect } from "bun:test";
import { Devices } from "../../app/devices.ts";
import { Door } from "../../app/door.ts";
import { type Bench, bench } from "../../exam/bench.ts";
import type { Coder } from "../code.ts";
import { openHands } from "../node/hands.ts";
import { startNode } from "../node/node.ts";
import { Nodes } from "../node/nodes.ts";
import { readRemoteFacts } from "../node/remoteFacts.ts";
import { Projects } from "../projects/book.ts";
import { LegacyProjects } from "../projects/legacyReleaseFixture.ts";
import { oldApprovals } from "./legacyDispatchFixture.ts";
import type { EffectKind, ReleaseProfile } from "./effectTypes.ts";

type Ask = Parameters<Coder["run"]>[0];
type Wire = (node: string, method: string, args: unknown, wait?: number) => Promise<unknown>;
export const REF = "refs/heads/main";
export const FAR = "另一台";
export const TEST = "bun test ./export.test.ts";
export const TASK = "写明导出时间的单位；验收：导出时间带单位";

function run(cwd: string, args: string[], input?: string): string {
  const got = Bun.spawnSync(["git", ...args], { cwd, stderr: "pipe", ...(input === undefined ? {} : { stdin: Buffer.from(input) }) });
  if (got.exitCode) throw new Error(`git ${args.join(" ")}：${got.stderr.toString()}`);
  return got.stdout.toString().replace(/\n$/, "");
}
/** 一个临时仓库，和在里面干活的几个动作。 */
export function workshop(path: string) {
  const git = (...args: string[]) => run(path, args), read = (name: string) => readFileSync(join(path, name), "utf8");
  const write = (name: string, text: string | Uint8Array) => { mkdirSync(dirname(join(path, name)), { recursive: true }); writeFileSync(join(path, name), text); };
  return {
    path, git, read, write, head: () => git("rev-parse", "HEAD"), short: (oid: string) => oid.slice(0, 7),
    append: (name: string, text: string) => appendFileSync(join(path, name), text),
    /** 只提交点名的这几个文件。 */
    commit(subject: string, ...files: string[]): string { git("add", "--", ...files); git("commit", "-qm", subject, "--", ...files); return git("rev-parse", "HEAD"); },
    /** 这件活要改的就是最后一行。 */
    edit: () => write("export.txt", read("export.txt").replace(/第八行.*/, "第八行，单位是秒")),
    /** 同一个文件里只提交最后一行，别人的那几行原样留着。 */
    commitLastLine(subject: string): string {
      const blob = run(path, ["hash-object", "-w", "--stdin"], `${git("show", "HEAD:export.txt").replace(/第八行.*/, "第八行，单位是秒")}\n`);
      git("update-index", "--cacheinfo", `100644,${blob},export.txt`);
      git("commit", "-qm", subject);
      return git("rev-parse", "HEAD");
    },
  };
}
export type Workshop = ReturnType<typeof workshop>;
/** 假代码 AI 的一轮。返回的就是它最后说的话。 */
export interface Round { n: number; prompt: string; repo: Workshop; ran(command?: string, code?: number | null): void }
export interface ShopOptions {
  readOnly?: boolean;
  review?(job: Ask): void;
  /** 旧版已批准的交付，继续走原来的两段流程。 */ legacy?: boolean;
  ai(round: Round): string | Promise<string>;
  /** 开工以前仓库里已经有的。 */ before?(repo: Workshop): void;
  /** 活派到另一台电脑上做。 */ far?: boolean;
  agent?: "codex" | "claude";
  /** 推上去会不会上线。 */ trigger?: ReleaseProfile["trigger"];
  /** 单独上线时打进包里的。 */ build?: string[];
  /** 夹在中枢和那台电脑中间，用来弄断或者改掉一句话。 */ wire?(method: string, call: () => Promise<unknown>): Promise<unknown>;
}

/** 考题共用的假场地：临时仓库、假远端、假代码 AI、假上线。派活、收活、推送、上线走的都是真代码。 */
export async function openShop(o: ShopOptions) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "xw-shop-")));
  const home = o.far ? join(dir, "far-home") : dir, path = join(home, "repo"), bare = join(dir, "bare.git"), hub = join(dir, "hub");
  mkdirSync(path, { recursive: true });
  run(dir, ["init", "-q", "--bare", bare]);
  const repo = workshop(path), trigger = o.trigger ?? "none";
  repo.git("init", "-qb", "main"); repo.git("config", "user.name", "Fixture"); repo.git("config", "user.email", "fixture@example.invalid");
  repo.write("export.txt", ["一", "二", "三", "四", "五", "六", "七", "八"].map(one => `第${one}行\n`).join(""));
  repo.write("notes.txt", "主人的文件\n");
  const first = repo.commit("A", "export.txt", "notes.txt");
  repo.git("remote", "add", "origin", bare); repo.git("push", "-q", "origin", REF);

  const asks: Ask[] = [], orders: string[] = [], pushed: string[] = [];
  const online = { version: "" };
  let lab: Bench | undefined;
  const coder: Coder = { id: o.agent ?? "codex", name: "假代码 AI", readOnly: () => !!o.readOnly, strictResume: o.agent !== "claude", run(job) {
    const work = async () => {
      if (job.prompt.includes("这次唯一批准的操作")) {
        await job.beforeContinuation?.();
        orders.push(job.prompt);
        const oid = /[0-9a-f]{40}/.exec(job.prompt)![0];
        if (/只把 \S+ 推到/.test(job.prompt)) { repo.git("push", "-q", "origin", `${oid}:${REF}`); pushed.push(oid); if (trigger === "auto") online.version = oid; }
        else online.version = repo.head();
        job.step({ said: "做完了" });
        return;
      }
      asks.push(job);
      job.step({ thread: "原来的对话" });
      job.step({ said: await o.ai({ n: asks.length, prompt: job.prompt, repo, ran: (command = TEST, code = 0) => job.step({ ran: { command, code } }) }) });
    };
    return { done: work(), stop: async () => true };
  } };
  const reader: Coder = { id: "codex", name: "假只读 Codex", strictResume: true, readOnly: () => !!o.readOnly, run(job) {
    if (job.mode !== "look" || !o.review) throw Error("只供评审");
    o.review(job);
    return { done: Promise.resolve(), stop: async () => true };
  } };
  const coders = () => !o.review ? [coder] : coder.id !== "codex" ? [coder, reader]
    : [{ ...coder, run: (job: Ask) => job.mode === "look" ? reader.run(job) : coder.run(job) }];
  const releaseVerifier = Object.assign(async (_verify: unknown, _environment: unknown, sha: string) => ({
    runId: "假上线", sourceOid: sha, state: online.version ? "succeeded" as const : "pending" as const, servedVersion: online.version, checks: { export: !!online.version },
  }), { configured: true, supports: () => true });
  const machine = { isolate: async () => false, remoteFixture: (one: string) => one === bare, releaseVerifier };
  const hands = await openHands({ dir: hub, home: o.far ? join(dir, "hub-home") : dir, now: () => lab?.clock.now() ?? Date.now(), rules: () => ({}), coders: () => o.far ? [] : coders(), ...machine });
  const devices = new Devices(hub, { now: Date.now }), book = new (o.legacy || o.trigger ? LegacyProjects : Projects)(hub, { now: Date.now, here: "本机", reserved: () => [] });
  book.report(o.far ? FAR : "本机", home, [{ path, remote: null, usedAt: Date.now() }], []);
  const nodes = new Nodes({ dir: hub, hands, devices, projects: () => book, rules: () => ({}), used() {}, changed() {} });
  const wire = (nodes as unknown as { hub: { request: Wire } }).hub, send = wire.request.bind(wire);
  if (o.wire) wire.request = (...args) => o.wire!(args[1], () => send(...args));
  const b: Bench = lab = await bench({ packages: nodes.packages(), review: nodes, changes: nodes, effects: nodes.effectOptions(id => b.core.changes?.effectSource(id)) });
  const door = new Door({ get core() { return b.core; }, devices, nodes, port: 0, agents: () => ({ agents: [] }), skew: () => 0, used() {}, seen() {},
    press: { card() {}, cancel() {}, stop: async () => "" }, changed() {} });
  // 配对过、连上过的手机才能点头。
  const paired = devices.add("测试手机", "phone"), phone = paired.device;
  devices.owner(new Request("http://localhost/", { headers: { authorization: `Bearer ${paired.token}` } }));

  const until = async (check: () => unknown, ms = 10_000) => {
    const end = Date.now() + ms;
    for (;;) try { b.core.tick(); check(); return; } catch (error) { if (Date.now() > end) throw error; await Bun.sleep(20); }
  };
  let node: Awaited<ReturnType<typeof startNode>> | undefined, token = "";
  const connect = async () => {
    node = await startNode({ dir: join(dir, "node"), home, hub: `http://127.0.0.1:${new URL(door.url!).port}`, token, coders, ...machine, log() {} });
    await until(() => expect(nodes.ready(FAR)).toBe(true));
  };
  if (o.far) { token = devices.add(FAR, "node").token; door.refresh(); await connect(); }

  if (o.legacy) oldApprovals(b.core);
  // 旧版项目资料只用于迁移和恢复考题。
  const found = await readRemoteFacts({ nodeId: "local", cwd: path, block: [], ref: REF, remoteName: "origin", oid: first, resolveOnly: true }, {
    inspect: async input => ({ ...input as { v: 1; probeId: string }, nodeId: "local", ok: true, observedAt: 1, kind: "local",
      facts: { root: path, gitDir: join(path, ".git"), commonDir: join(path, ".git"), branch: REF, head: first, objectFormat: "sha1", recent: [] } }),
    fixture: one => one === bare });
  if (!found.ok) throw new Error("假远端没认出来");
  const register = (trigger: ReleaseProfile["trigger"]) => {
    if (!(book instanceof LegacyProjects)) throw new Error("新项目没有发布配置");
    const profile = book.setReleaseProfile(book.all()[0].id, { remoteName: "origin", targetKey: found.target.targetKey, ref: REF, trigger,
      ...(trigger === "none" ? {} : { environment: "dev", verify: { adapter: "version-json", resource: "fixture", checks: ["export"] } }),
      ...(trigger === "manual" ? { build: { paths: o.build ?? ["export.txt"] } } : {}) }, "fixture");
    if (trigger !== "none") book.acknowledgeReleaseRisk(profile, phone.id);
  };
  if (book instanceof LegacyProjects) register(trigger);
  o.before?.(repo);

  const changes = () => b.core.changes!, effects = () => b.core.effects!;
  /** 最近一件活现在的样子。补做过的看最后一轮。 */
  const now = () => { const row = b.core.store.get<{ job_id: number }>("select job_id from deliveries where kind='change' order by created_at desc, rowid desc limit 1"); return row && changes().forJob(row.job_id); };
  const mail = (key: string) => String(b.core.store.get("select body from inbox where key like ? order by id desc limit 1", `${key}:%`)?.body ?? "");
  const reach = async (...phases: string[]) => { await until(() => expect(phases).toContain(now()?.phase ?? "")); return now()!; };
  const self = {
    b, dir, repo, bare, first, register, asks, orders, pushed, online, phone, nodes, until, now, changes, effects, connect,
    remote: () => run(bare, ["rev-parse", REF]),
    /** 同事从另一份拷贝推一个提交上去。 */
    mate(subject = "同事的") {
      const at = join(dir, "mate");
      run(dir, ["clone", "-q", "-b", "main", bare, at]);
      const other = workshop(at);
      other.git("config", "user.name", "Mate"); other.git("config", "user.email", "mate@example.invalid");
      other.write("mate.txt", "同事\n");
      const oid = other.commit(subject, "mate.txt");
      other.git("push", "-q", "origin", REF);
      return oid;
    },
    disconnect: async () => { await node?.stop(); node = undefined; },
    async ask(words = TASK, more: Record<string, unknown> = {}, device?: string) {
      const turn = await b.turn("owner", words);
      if (device) b.core.store.run("update inbox set owner_device=? where id=?", device, turn.mails[0].id);
      b.core.gate.request("job_code", { project: "~/repo", ...(o.far ? { machine: FAR } : {}), task: words, ...more }, turn);
      b.end();
      await b.pass(6);
    },
    /** 等到能验收。停在半路的，把原因一起亮出来。 */
    async done() { const view = await reach("checking", "blocked", "failed"); expect([view.phase, view.reason]).toEqual(["checking", undefined]); return view; },
    async stopped() { const view = await reach("checking", "blocked", "failed"); expect(view.phase).toBe("blocked"); return view.reason ?? ""; },
    /** 替玄武逐条写结论。不写就是都符合。 */
    judge(verdict: "pass" | "fail" | "unknown" = "pass", reason = "看过改动，符合要求") {
      const view = now()!;
      return changes().check({ deliveryId: view.deliveryId, rev: view.rev, candidateId: view.candidateId!, attemptId: view.attemptId,
        items: view.requirements.map(one => ({ requirementId: one.id, verdict, refs: view.evidence.map(seen => seen.id), reason })) }, view.attemptId);
    },
    async accept(verdict: "pass" | "unknown" = "pass", reason?: string) { await self.done(); self.judge(verdict, reason); return await reach("delivered", "ready", "blocked"); },
    /** 收活时给玄武的信，和验收完的结果。 */
    letter: () => mail("change"), result: () => mail("change-result"),
    /** 推完、上完以后给玄武的结果。 */
    shipped: () => mail("effect"),
    /** 主人在手机上点“推上去”或“上线”，出一张要点头的卡。 */
    async offer(kind: EffectKind, scope?: string) {
      const id = now()!.deliveryId, version = changes().effectSource(id)?.version ?? effects().optionalDelivery(id)?.version;
      const plan = await effects().plan(id, version ?? "", kind, phone, scope), card = Number(plan.actionRef.slice(1));
      return { ...plan, card, text: b.core.gate.preview(b.core.gate.row(card)), state: () => b.core.gate.row(card).state };
    },
    async approve(plan: { card: number; effectId: string }) {
      expect(b.core.gate.approve(plan.card, phone.id)).toBe(true);
      return await self.settled(plan.effectId);
    },
    async settled(effectId: string) {
      await until(() => expect(["confirmed", "failed", "notStarted", "void"]).toContain(effects().get(effectId)?.state ?? ""));
      return effects().get(effectId)!;
    },
    async close() { await node?.stop(); door.close(); nodes.close(); b.dispose(); book.close(); rmSync(dir, { recursive: true, force: true }); },
  };
  return self;
}
export type Shop = Awaited<ReturnType<typeof openShop>>;
