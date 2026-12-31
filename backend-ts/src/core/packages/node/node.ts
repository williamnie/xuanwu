import { Database } from "bun:sqlite";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { NodeAgent, type NodeCommandHandler } from "../../../nodes/agent.ts";
import type { Receipt } from "../../journal.ts";
import type { Used } from "../../model.ts";
import type { Log, WorkerFailure } from "../../package.ts";
import { type Coder, MOST } from "../code.ts";
import type { FileRules } from "../files.ts";
import type { Ask } from "../remote/ear.ts";
import { type HandsOptions, openHands } from "./hands.ts";
import { HANDOVER } from "./handover.ts";
import { INSPECT_METHOD, inspectFailure, inspectLink, isInspectAsk } from "./deliveryWire.ts";
import { REVIEW_START, REVIEW_STATUS, REVIEW_STOP, isReviewQuery, isReviewStart } from "./deliveryReviewWire.ts";
import { COLLABORATE, PAUSED_STATUS, isCommand } from "../../collaboration/wire.ts";
import { CHANGE_START, CHANGE_STATUS, CHANGE_STOP, isChangeStart, isChangeQuery } from "./deliveryChangeWire.ts";
import {
  REMOTE_FACTS, EFFECT_FACTS, EFFECT_PREPARE, EFFECT_START, EFFECT_STATUS, EFFECT_STOP, EFFECT_RELEASE,
  isRemoteFacts, isEffectFacts, isEffectPrepare, isEffectQuery, isEffectStart,
} from "./deliveryEffectWire.ts";

/** 中枢和干活的电脑之间说的话。 */
export interface RunAsk { name: string; args: Record<string, unknown>; /** 动作编号；只是看的没有。 */ id: string; call: string; block: string[] }
export interface RunAnswer { receipt: Receipt; logs: Array<Parameters<Log>> }
export interface EarAsk { ask: Ask; block: string[] }
export interface JobAsk { ref: string; id: string; kind: string; task: string; args?: Record<string, unknown>; /** 上次断了，接着干。 */ again?: boolean; /** 这个活的编号，重送也不变。这台没见过它，就是上次根本没送到。 */ call?: string; block: string[]; /** 这台同时最多几个代码活。 */ most?: number }
/** folders 是登记过的项目目录，顺便问问还在不在。 */
export interface AboutAsk { folders?: string[]; manual?: string[]; block?: string[] }
export type JobNews = { type: "title" } | { type: "progress" | "note"; text: string } | { type: "log"; log: Parameters<Log> } | { type: "used"; used: Used } | { type: "finish"; ok: boolean; text: string; failure?: WorkerFailure };

/** 一次答复最多这么大，再大会撑破一次请求的上限，一直重发。 */
const ANSWER_MAX = 8_000_000;

export interface NodeOptions extends Omit<HandsOptions, "now" | "rules" | "onUsage"> {
  hub: string; token: string; coders(): Coder[];
  fetch?: typeof fetch; log?: (event: Record<string, unknown>) => void;
}

/**
 * 干活的电脑：主动连到玄武所在的那台，照它说的动手。连接、断线重连、补发用老玄武的 NodeAgent。
 * 要不要做由中枢的关口定；哪些文件能碰，这台自己再守一遍，主人在这台的 settings.json 里放行的只算这台的。
 */
export async function startNode(o: NodeOptions) {
  const { dir } = o;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = new Database(join(dir, "node.lock"), { create: true });
  try { lock.run("pragma busy_timeout=0"); lock.run("pragma locking_mode=exclusive"); lock.run("begin exclusive"); } catch { lock.close(); throw new Error("这台电脑上已经有一个在跑了"); }
  let block: string[] = [], stopped = false, most: number | undefined;
  const ownRules = (): FileRules => {
    const file = join(dir, "settings.json");
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { files?: FileRules }).files ?? {} : {};
  };
  const rules = (): FileRules => {
    const own = ownRules();
    return { allow: own.allow, block: [...own.block ?? [], ...block] };
  };
  /** 在跑的活。 */
  const jobs = new Map<string, { id: string; stop(): Promise<number | string> }>();
  const hands = await openHands({ ...o, now: () => Date.now(), rules, most: () => most ?? MOST });
  const trace = (kind: string, status: string, detail: object) => appendFileSync(join(dir, "trace.jsonl"), `${JSON.stringify({ at: Date.now(), kind, status, ...detail })}\n`, { mode: 0o600 });
  const tell = (ref: string, news: JobNews) => { if (!stopped) agent.emitRunEvent(ref, news); };

  /** 做过的动作有没有做成。回音丢了，中枢靠它查。按这一趟的编号记：玄武换过库，动作编号会从头数。 */
  const book = join(dir, "acts.json");
  const acts = new Map<string, string>(existsSync(book) ? JSON.parse(readFileSync(book, "utf8")) as Array<[string, string]> : []);
  const mark = (call: string, state: string) => {
    acts.delete(call); acts.set(call, state);
    save();
  };
  /** 收到过的活另外留够，别被零碎动作挤掉。 */
  const save = () => {
    writeFileSync(`${book}.new`, JSON.stringify([...[...acts].filter(one => one[1] === "job").slice(-500), ...[...acts].filter(one => one[1] !== "job").slice(-500)]));
    renameSync(`${book}.new`, book);
  };
  const looking = new Map<string, AbortController>();

  // 只有新会话需要命名时才问中枢。超时或主人改了名就不再等。
  const titles = new Map<string, (title: string | null) => void>();
  function askTitle(ref: string, signal: AbortSignal): Promise<string | null> {
    if (signal.aborted) return Promise.resolve(null);
    return new Promise(resolve => {
      const leave = () => finish(null);
      const finish = (title: string | null) => {
        titles.delete(ref);
        signal.removeEventListener("abort", leave);
        resolve(title);
      };
      titles.set(ref, finish);
      signal.addEventListener("abort", leave, { once: true });
      tell(ref, { type: "title" });
    });
  }

  const handlers: Record<string, NodeCommandHandler> = {
    async [INSPECT_METHOD](params, agent) {
      if (isInspectAsk(params) && params.nodeId !== agent.nodeId) return inspectFailure(inspectLink(params), "denied");
      return hands.inspectTarget(params, trace, undefined, ownRules());
    },
    async [HANDOVER](params, agent) {
      if ((params as { nodeId?: unknown }).nodeId !== agent.nodeId) throw new Error("取证的设备对不上");
      return await hands.handover(params, trace, ownRules());
    },
    async [REVIEW_START](params, agent) {
      if (!isReviewStart(params) || params.link.nodeId !== agent.nodeId) throw new Error("评审的编号或设备对不上");
      return await hands.startReview(params, trace, ownRules);
    },
    async [REVIEW_STATUS](params, agent) {
      if (!isReviewQuery(params) || params.link.nodeId !== agent.nodeId) throw new Error("评审的编号或设备对不上");
      return hands.reviewStatus(params.link);
    },
    async [REVIEW_STOP](params, agent) {
      if (!isReviewQuery(params) || params.link.nodeId !== agent.nodeId) throw new Error("评审的编号或设备对不上");
      return await hands.stopReview(params.link);
    },
    async [CHANGE_START](params, agent) {
      if (!isChangeStart(params) || params.link.nodeId !== agent.nodeId) throw new Error("改动的编号或设备对不上");
      const stream = agent.stream;
      return await hands.changes.start(params, () => !stopped && !!stream && agent.stream === stream, trace);
    },
    async [COLLABORATE](params, agent) {
      if (!isCommand(params) || params.link.nodeId !== agent.nodeId) throw new Error("执行中的任务或设备对不上");
      if (params.purpose !== "assess") hands.changes.holdOpening(params.link);
      return hands.collaborate(params);
    },
    async [PAUSED_STATUS](params, agent) {
      if (!isChangeQuery(params) || params.link.nodeId !== agent.nodeId) throw new Error("改动的编号或设备对不上");
      return hands.changes.pausedStatus(params.link);
    },
    async [CHANGE_STATUS](params, agent) {
      if (!isChangeQuery(params) || params.link.nodeId !== agent.nodeId) throw new Error("改动的编号或设备对不上");
      return hands.changes.status(params.link, trace);
    },
    async [CHANGE_STOP](params, agent) {
      if (!isChangeQuery(params) || params.link.nodeId !== agent.nodeId) throw new Error("改动的编号或设备对不上");
      return await hands.changes.stop(params.link);
    },
    async [REMOTE_FACTS](params, agent) {
      if (!isRemoteFacts(params) || params.nodeId !== agent.nodeId) throw new Error("取证的设备对不上");
      const { v: _v, ...ask } = params;
      return await hands.remoteFacts(ask);
    },
    async [EFFECT_FACTS](params, agent) {
      if (!isEffectFacts(params) || params.source.nodeId !== agent.nodeId) throw new Error("交付的设备对不上");
      return await hands.effectFacts(params.source, params.profile, params.mode, params.block);
    },
    async [EFFECT_PREPARE](params, agent) {
      if (!isEffectPrepare(params) || params.plan.nodeId !== agent.nodeId) throw new Error("交付的设备对不上");
      return await hands.prepareEffect({ ...params.plan, nodeBlock: params.block });
    },
    async [EFFECT_START](params, agent) {
      if (!isEffectStart(params) || params.nodeId !== agent.nodeId) throw new Error("交付的设备对不上");
      const stream = agent.stream;
      return await hands.startEffect(params, async () => !!stream && stream === agent.stream && await agent.authorizeEffect(params));
    },
    async [EFFECT_STATUS](params, agent) {
      if (!isEffectQuery(params) || params.nodeId !== agent.nodeId) throw new Error("交付的设备对不上");
      return hands.effectStatus(params.effectId, params.nodeId);
    },
    async [EFFECT_STOP](params, agent) {
      if (!isEffectQuery(params) || params.nodeId !== agent.nodeId) throw new Error("交付的设备对不上");
      return await hands.stopEffect(params.effectId, params.nodeId);
    },
    async [EFFECT_RELEASE](params, agent) {
      if (!isEffectPrepare(params) || params.plan.nodeId !== agent.nodeId) throw new Error("交付的设备对不上");
      return await hands.release(params.plan);
    },
    "core.title"(params) {
      const { ref, title } = params as { ref: string; title: string | null };
      titles.get(ref)?.(title);
      return Promise.resolve(null);
    },
    "core.about": params => { const { folders, manual, block: more } = params as AboutAsk; if (more) block = more; return Promise.resolve({ ...hands.about(), ...(folders ? { repos: hands.repos(folders, manual), manualChecked: true } : {}) }); },
    async "core.run"(params): Promise<RunAnswer> {
      const { name, args, id, call, block: more } = params as RunAsk;
      block = more;
      const action = hands.actions.get(name), logs: RunAnswer["logs"] = [];
      const lacks = hands.lacks(name);
      if (!action || lacks) return { receipt: { ok: false, text: lacks ?? `这台没有 ${name}` }, logs };
      const cancel = new AbortController();
      looking.set(call, cancel);
      if (id) mark(call, "started");
      try {
        const receipt = await action.run(args, id, cancel.signal, (...line) => { logs.push(line); trace(...line); });
        if (id) mark(call, receipt.ok ? "done" : "not_done");
        const answer = { receipt, logs };
        return JSON.stringify(receipt).length > ANSWER_MAX ? { receipt: { ok: receipt.ok, text: `${receipt.text}\n（东西太大，没带回来。用 carry_file 拿过去再看）` }, logs } : answer;
      } finally { looking.delete(call); }
    },
    "core.cancel": params => { looking.get((params as { call: string }).call)?.abort(); return Promise.resolve(null); },
    "core.check": params => Promise.resolve(({ done: "done", started: "unknown" } as Record<string, string>)[acts.get((params as { call: string }).call) ?? ""] ?? "not_done"),
    "core.job"(params, agent) {
      const { ref, id, kind, task, args, again, call, block: more, most: limit } = params as JobAsk;
      block = more; most = limit;
      if (kind === "code" && args?.issueId) args.issueTitle = (signal: AbortSignal) => askTitle(ref, signal);
      const worker = hands.workers.get(kind);
      if (!worker) throw new Error(`这台没有 ${kind} 这种活`);
      let over = false;
      const wires = {
        onUsage: (used: Used) => tell(ref, { type: "used", used }),
        id, task, args, log: ((...line) => { trace(...line); tell(ref, { type: "log", log: line }); }) as Log,
        progress: (text: string) => tell(ref, { type: "progress", text }), note: (text: string) => tell(ref, { type: "note", text }),
        finish: (ok: boolean, text: string, failure?: WorkerFailure) => { over = true; tell(ref, { type: "finish", ok, text, failure }); jobs.delete(ref); agent.finishRun(ref); },
      };
      agent.trackRun(ref);
      // 先记下收到了再开工：送到过的只接着干，绝不从头再来。
      const lost = again && !!call && !!args && !acts.has(call), fresh = !!call && !acts.has(call);
      if (fresh) mark(call, "job");
      try {
        const running = again && !lost ? worker.resume?.(wires) : worker.start(wires);
        if (!running) throw new Error("之前的对话接不上了");
        if (!over) jobs.set(ref, { id, stop: running.stop });
      } catch (error) {
        if (fresh) { acts.delete(call); save(); } // 根本没开工
        agent.finishRun(ref);
        throw error;
      }
      return Promise.resolve(null);
    },
    async "core.stop"(params) {
      const { ref } = params as { ref: string };
      const left = await jobs.get(ref)?.stop() ?? 0;
      if (!left) { jobs.delete(ref); agent.finishRun(ref); }
      return left;
    },
    async "core.take"(params) { const { path, offset, block: more } = params as { path: string; offset: number; block: string[] }; block = more; const logs: RunAnswer["logs"] = []; try { return { ...hands.take(path, offset, (...line) => { logs.push(line); trace(...line); }), logs }; } catch (error) { return { problem: error instanceof Error ? error.message : String(error), logs }; } },
    /** 玄武那边的技能带过来。一样的就不用再传；这边装出来的依赖留着。 */
    async "core.skill"(params) {
      const { name, stamp, call = "", offset = 0, data, last } = params as { name: string; stamp: string; call?: string; offset?: number; data?: string; last?: boolean };
      if (!/^[\p{L}\p{N}_-]{1,64}$/u.test(name) || !/^\w+$/.test(stamp)) throw new Error("技能的名字不对");
      const seal = join(`${hands.skills.dir}-kept`, `.${name}.stamp`);
      if (!data) return hands.skills.original(name) !== undefined && existsSync(seal) && readFileSync(seal, "utf8") === stamp;
      if (!/^[\w-]{8,64}$/.test(call)) throw new Error("编号不对");
      const half = join(dir, `.${call}.tgz`), part = Buffer.from(data, "base64");
      if (offset) { if (statSync(half).size !== offset) throw new Error("中间少了一段"); appendFileSync(half, part); } else writeFileSync(half, part);
      if (!last) return true;
      const at = join(dir, `.${call}.skill`);
      mkdirSync(at);
      const child = Bun.spawn(["tar", "-xzf", half, "-C", at], { stdout: "ignore", stderr: "pipe" }), code = await child.exited;
      rmSync(half, { force: true });
      if (code) rmSync(at, { recursive: true, force: true });
      if (code) throw new Error(`技能没解开：${(await new Response(child.stderr).text()).slice(0, 200)}`);
      hands.skills.carry(at, name);
      writeFileSync(seal, stamp);
      return true;
    },
    /** 主人自己在这台上开的会话：看、送话、批准。 */
    "core.ear"(params) { const { ask, block: more } = params as EarAsk; block = more; return hands.ear.ask(ask); },
    "core.steps"(params) { const { job, block: more } = params as { job: string; block: string[] }; block = more; return hands.steps(job); },
    "core.put": params => Promise.resolve(hands.put(params as Parameters<typeof hands.put>[0])),
  };
  const agent: NodeAgent = new NodeAgent({ hubUrl: o.hub, token: o.token, allowedRoots: [], handlers, fetch: o.fetch, log: o.log, info: () => ({ hostname: hostname(), os: process.platform, providers: [], version: "" }) });
  const done = agent.run();
  done.catch(() => undefined);
  return { done, /** 普通活留给重启对账。指定版本评审停在原尝试，不能另开。 */ async stop() { if (stopped) return; stopped = true; agent.stop(); await done.catch(() => undefined); hands.closeReviews(); hands.changes.close(); hands.closeEffects(); lock.close(); } };
}
