import { lstatSync, appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { type ExternalSessionProvider, NativeSessionContinuationExecutor } from "../../../app/sessionContinuationExecutor.ts";
import { DAY } from "../../clock.ts";
import type { Used } from "../../model.ts";
import type { Log, Package } from "../../package.ts";
import { Skills } from "../../skills.ts";
import { type Coder, type CodeOptions, codePackage } from "../code.ts";
import { FileDoor, type FileRules, filesPackage, holdsKey } from "../files.ts";
import { openRepos, type Repo } from "../projects/repos.ts";
import { type Exchange, type Heard, type Mouth, openEar } from "../remote/ear.ts";
import { openDirectNode } from "../remote/directNode.ts";
import { sessionsPackage, type Working } from "../sessions.ts";
import { canIsolate, type ShellOptions, shellPackage } from "../shell.ts";
import { inspectTarget } from "./inspectTarget.ts";
import { readHandover } from "./handover.ts";
import { openReviewRunner } from "./reviewRunner.ts";
import { startBoundReview } from "./boundReview.ts";
import type { ReviewStart } from "./deliveryReviewWire.ts";
import { openDeliveryRun } from "./deliveryRun.ts";
import { effectFacts, prepareEffectFacts } from "./boundEffects.ts";
import type { EffectPlan, EffectSource, ReleaseProfile } from "../delivery/effectTypes.ts";
import { readRemoteFacts } from "./remoteFacts.ts";
import { openReleaseProbe } from "./releaseProbe.ts";
import { Refused } from "../../turn.ts";
import { checkpointOf } from "../../followup/takeovers.ts";
import { openBoundChanges } from "./boundChange.ts";
import type { ChangeStart } from "./deliveryChangeWire.ts";
import type { ChangeFacts } from "../delivery/changeTypes.ts";
import { unread, viewFacts } from "../delivery/changeEvidence.ts";
import { startFacts } from "../delivery/handover.ts";

export interface HandsOptions {
  watchClock?: CodeOptions["watchClock"];
  /** 放底账、留底和玄武自己那个目录的地方。 */
  dir: string; home: string; now(): number; rules(): FileRules; coders(): Coder[]; /** 能往主人自己的会话里送话的那几家。 */ speakers?(): Partial<Record<string, ExternalSessionProvider>>;
  /** 同时最多跑几个代码活。 */ most?(): number;
  /** 命令前面套的那层，玄武自己这台才有。 */ veil?: string[];
  onUsage?(used: Used): void; isolate?(): Promise<boolean>; /** 测试用。 */ shell?: Pick<ShellOptions, "env" | "limits">;
  /** 本地裸仓库只给隔离夹具放行。 */
  remoteFixture?(path: string): boolean;
  releaseVerifier?: ReturnType<typeof openReleaseProbe>;
}
/** 一台电脑说自己有什么。 */
export interface About { os: string; home: string; work: string; /** 有没有隔离环境。命令都能跑。 */ shell: boolean; coders: Array<{ id: string; name: string; problem: string | null; /** false 是模型要在它自己那里定。 */ models?: boolean }>; sessions: string[]; /** 主人自己的 AI 正在哪些目录里干活。老版本的电脑不报。 */ working?: Working[]; /** 主人和玄武在哪些仓库里干过活。问的时候带上登记过的目录才答，老版本的不答。 */ repos?: Repo[]; manualChecked?: boolean; delivery?: { v: 1; inspect: Array<"local" | "candidate">; readOnly?: string[]; deepReview?: true; plainReview?: true; resumeLook?: true; attemptReceipts?: true; collaboration?: { v: 1; steer: string[] }; direct?: true; managedWrite?: string[]; issueImages?: true; effects?: Array<"push" | "deploy">; remoteFacts?: true; commitEvidence?: true; createdFileEvidence?: true; /** 能只看提交。没有的要先更新才派改代码的活。 */ handover?: true } }
export type Hands = Awaited<ReturnType<typeof openHands>>;
export const CHUNK = 1_000_000;
const MOST = 200_000_000;
/** 多久没碰过的仓库就不报了。 */
const RECENT = 7;

/** 在一台电脑上动手的全部本事：文件、命令、派活、看主人的会话。玄武自己这台和别的电脑用的是同一份。 */
export async function openHands(o: HandsOptions) {
  const work = join(o.dir, "work"), skills = new Skills(join(o.dir, "skills")), { home, rules } = o;
  mkdirSync(work, { recursive: true });
  const shell = await (o.isolate ?? (() => canIsolate(work)))();
  const door = new FileDoor({ home, work, backup: join(o.dir, "backup"), rules });
  const sessions = sessionsPackage({ home, rules, now: o.now });
  const direct = o.speakers && openDirectNode({ dir: o.dir, door, providers: o.speakers, now: o.now });
  const mouth: Mouth | undefined = o.speakers && new NativeSessionContinuationExecutor({ providers: o.speakers, stateDir: join(o.dir, "remote"), attachmentWork: work,
    resolveAllowedPath: path => ear.allowed(path), nativeChat: target => ear.nativeChat(target) });
  const ear = openEar({ home, rules, now: o.now, direct, mouth: () => mouth });
  const code = codePackage({ watchClock: o.watchClock, dir: join(o.dir, "code"), home, rules, coders: o.coders, onUsage: o.onUsage, most: o.most, always: true, fileOf: sessions.fileOf });
  const reviews = openReviewRunner(join(o.dir, "review-attempts.db"), work, code.startReview, o.now);
  const effectFactsOptions = {
    inspect: (input: unknown) => inspectTarget(input, { home, work, rules: rules(), now: o.now, log: () => undefined }),
    handover: (input: unknown) => readHandover(input, { home, work, rules: rules(), log: () => undefined }),
    fixture: o.remoteFixture, networkHome: home, block: () => rules().block ?? [], strictAuthor: code.strictAuthor,
  };
  const effects = openDeliveryRun({
    path: join(o.dir, "delivery-receipts.db"), now: o.now,
    inspect: plan => prepareEffectFacts(plan, { ...effectFactsOptions, block: () => [...effectFactsOptions.block(), ...plan.nodeBlock ?? []] }),
    launch: (plan, finish, allow) => code.startEffect(plan, allow, finish),
  });
  const verifyRelease = o.releaseVerifier ?? openReleaseProbe(process.env.XUANWU_RELEASE_VERIFIERS);
  const repos = openRepos({ home: door.home, now: o.now, skip: path => !!door.why(path) || path === o.dir || path.startsWith(`${o.dir}/`), worked: () => [...sessions.worked(RECENT), ...code.worked(o.now() - RECENT * DAY)] });
  const packages: Package[] = [
    await shellPackage({ work, skills, isolate: () => Promise.resolve(shell), veil: o.veil, ...o.shell }),
    filesPackage({ home, work, backup: join(o.dir, "backup"), rules }),
    code,
    sessions,
  ];
  const actions = new Map(packages.flatMap(pack => pack.actions).map(action => [action.name, action]));
  const workers = new Map(packages.flatMap(pack => pack.workers ?? []).map(worker => [worker.name, worker]));
  const changeJob = ({ link: { deliveryId, rev, attemptId, nodeId, jobRef }, task, limit, author, send, shipOnly }: ChangeStart, before: ChangeFacts) =>
    ({ id: jobRef, task, change: { deliveryId, rev, attemptId, nodeId, before, limit, author, send, shipOnly }, progress() {} });
  const changes = openBoundChanges({ path: join(o.dir, "change-receipts.db"), now: o.now,
    async originalIdle(ask) {
      const original = ask.originalSession;
      if (!original) return true;
      const hits = await ear.ask({ do: "list" }) as Heard[];
      const one = hits.find(item => item.agent === original.agent && item.id === original.id && item.cwd === ask.cwd);
      if (!one || one.busy !== false || one.stopAt < one.promptAt) return false;
      const transcript = await ear.ask({ do: "read", agent: original.agent, id: original.id }) as Exchange[] | null;
      const lastOwner = transcript?.findLast(turn => turn.user)?.user;
      return !!lastOwner && checkpointOf({ ...one, lastOwner }) === original.checkpoint;
    },
    async inspect({ link: { nodeId, deliveryId, rev, attemptId }, cwd, block, beforeKey }, log) {
      if (beforeKey) return viewFacts(await inspectTarget({ v: 1, kind: "local", includeDirty: true, nodeId, deliveryId, rev, attemptId, cwd, block }, { home, work, now: o.now, rules: rules(), log }));
      const seen = await readHandover({ v: 1, nodeId, cwd, block }, { home, work, rules: rules(), log });
      if (!seen.ok) throw new Refused(unread(seen.reason));
      return startFacts(seen, seen.repository.head);
    },
    launch(ask, before, observe, finish, log) {
      const issue = ask.issue;
      const images = issue?.images.map(name => {
        const file = join(work, name);
        if (!name.startsWith("issue-" + issue.id + "-") || basename(name) !== name || !lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
          throw new Refused("这张单的图片没有收齐，没开工");
        }
        return file;
      });
      // 用谁、装没装、现在能不能用，都照本机派活的规矩来。
      return workers.get("code")!.start({ ...changeJob(ask, before), args: { ...ask.options, agent: ask.author?.agent ?? ask.options.agent, project: ask.cwd,
        ...(issue && images ? { issueId: issue.id, issueTitle: async () => null, issueImages: () => images } : {}) }, observe, finish, log });
    },
    resume: (ask, before, observe, finish, log) => workers.get("code")!.resume!({ ...changeJob(ask, before), observe, finish, log }),
  });
  return {
    // 仓库扫描返回真实路径，本机和执行端上报的主目录也要用同一种写法。
    work, home: door.home, packages, actions, workers, ear, repos, busy: code.busy, steps: code.steps,
    /** 这台做不了的原因。 */
    lacks(name: string): string | undefined {
      return ["code", "code_look", "look_code"].includes(name) && !o.coders().length ? "没装能派的代码 AI" : undefined;
    },
    about: (): About => {
      const coders = o.coders();
      return { os: process.platform, home: door.home, work, shell, coders: coders.map(({ id, name, problem, models }) => ({ id, name, problem: problem?.() ?? null, ...(models === false ? { models } : {}) })),
        sessions: sessions.now!().rows, working: sessions.editing(), delivery: { v: 1, inspect: ["local", "candidate"], attemptReceipts: true,
          collaboration: { v: 1, steer: coders.filter(one => one.steer && !one.problem?.()).map(one => one.id) },
          readOnly: coders.filter(one => one.looks !== false && !one.problem?.() && one.readOnly?.(work, "review-check") === true).map(one => one.id),
          deepReview: true, plainReview: true, direct: true, resumeLook: true, managedWrite: coders.filter(one => !one.problem?.()).map(one => one.id),
          issueImages: true, remoteFacts: true, commitEvidence: true, createdFileEvidence: true, handover: true,
          effects: coders.some(one => !one.problem?.()) ? ["push", ...(verifyRelease.configured ? ["deploy" as const] : [])] : [] } };
    },
    inspectTarget: (ask: unknown, log: Log, signal?: AbortSignal, current = rules()) =>
      inspectTarget(ask, { home, work, rules: current, now: o.now, log, signal }),
    /** 只看提交，和目录里还有什么没提交。 */
    handover: (ask: unknown, log: Log = () => undefined, current = rules()) => readHandover(ask, { home, work, rules: current, log }),
    startReview: (ask: ReviewStart, log: Log, current = rules, local?: import("../delivery/reviewTypes.ts").LocalReviewer) => startBoundReview(ask,
      probe => inspectTarget(probe, { home, work, rules: current(), now: o.now, log }), reviews.start, { home, work, rules: current, log }, local),
    reviewStatus: reviews.status, stopReview: reviews.stop, closeReviews: reviews.close,
    changes, collaborate: code.collaborate,
    remoteFacts: (input: unknown) => readRemoteFacts(input, effectFactsOptions),
    effectFacts: (source: EffectSource, profile: ReleaseProfile, mode: "plan" | "verify", blocked: string[] = []) =>
      effectFacts(source, profile, { ...effectFactsOptions, block: () => [...effectFactsOptions.block(), ...blocked] }, mode),
    prepareEffect: (plan: EffectPlan) => {
      if ((plan.kind === "deploy" || plan.profile.trigger === "auto") && !verifyRelease.supports(plan.profile.verify, plan.profile.environment)) {
        throw new Refused("执行机没有登记这个环境的上线核验");
      }
      return effects.prepare(plan);
    },
    startEffect: effects.start, effectStatus: effects.status, stopEffect: effects.stop, closeEffects: effects.close,
    release: (plan: EffectPlan) => verifyRelease(plan.profile.verify, plan.profile.environment, plan.oid),

    skills,
    /** 从这台拿走一份文件，一段一段的。过的是同一个门。 */
    take(path: string, offset: number, log: Log): { name: string; size: number; data: string } {
      const file = door.enter(path, "take", offset ? () => undefined : log), { size } = statSync(file);
      if (!statSync(file).isFile()) throw new Error("这不是文件");
      if (size > MOST) throw new Error(`太大了，最多 ${MOST / 1_000_000} MB`);
      if (!offset && size < 100_000 && holdsKey(readFileSync(file, "utf8"))) { log("file", "denied", { path: file, how: "take", why: "里面是私钥" }); throw new Error("里面是私钥，不能拿"); }
      const buffer = Buffer.alloc(Math.min(CHUNK, Math.max(0, size - offset))), fd = openSync(file, "r");
      try { readSync(fd, buffer, 0, buffer.length, offset); } finally { closeSync(fd); }
      return { name: basename(file), size, data: buffer.toString("base64") };
    },
    /** 放一份到玄武在这台的目录里。收齐了才改成正式的名字，返回放在哪。 */
    put(part: { call: string; name: string; offset: number; data: string; last: boolean }): string {
      if (!/^[\w-]{8,64}$/.test(part.call)) throw new Error("编号不对");
      const half = join(work, `.${part.call}.part`), bytes = Buffer.from(part.data, "base64");
      if (part.offset) { if (statSync(half).size !== part.offset) throw new Error("中间少了一段"); appendFileSync(half, bytes); } else writeFileSync(half, bytes);
      if (!part.last) return "";
      const name = basename(part.name).replace(/^\.+/, "") || "没名字", ext = extname(name);
      let to = join(work, name);
      for (let n = 2; existsSync(to); n++) to = join(work, `${basename(name, ext)}-${n}${ext}`);
      renameSync(half, to);
      return to;
    },
  };
}
