import type { ChangeFacts, ChangeTarget } from "../delivery/changeTypes.ts";
import type { EffectReceipt, EffectPlan, EffectSource, EffectStart, EffectsOptions, ReleaseProfile } from "../delivery/effectTypes.ts";
import type { Projects } from "../projects/book.ts";
import { Refused } from "../../turn.ts";
import { INSPECT_TIMEOUT, type InspectResult } from "./deliveryWire.ts";
import { HANDOVER, type HandoverAsk, type HandoverFields, type HandoverResult, isHandoverResult } from "./handover.ts";
import type { About, Hands } from "./hands.ts";
import type { RemoteFacts } from "./remoteFacts.ts";
import {
  REMOTE_FACTS, EFFECT_FACTS, EFFECT_PREPARE, EFFECT_START, EFFECT_STATUS, EFFECT_STOP, EFFECT_RELEASE,
  isEffectAuthorization, isEffectObservation, isEffectPrepared, isEffectReceipt, isReleaseObservation, isRemoteFactsResult,
} from "./deliveryEffectWire.ts";

interface Options {
  hands(): Hands;
  projects(): Projects | undefined;
  device(name: string): string | undefined;
  resolve(node: string, root: string): { machine: string; path: string } | undefined;
  connection(node: string): { about?: About; generation: symbol } | undefined;
  block(): string[];
  trusted(id: string): boolean;
  inspect(input: unknown): Promise<InspectResult>;
  send(node: string, method: string, args: unknown, timeout: number): Promise<unknown>;
}
const shape = (ask: EffectStart) => JSON.stringify([ask.nodeId, ask.effectId, ask.prepareId, ask.factsDigest, ask.gateRef, ask.expiresAt]);
const unknown = (effectId: string, nodeId: string): EffectReceipt => ({ effectId, nodeId, state: "unknown", observedAt: Date.now() });

export function deliveryClient(options: Options) {
  const guards = new Map<string, { key: string; generation: symbol; until: number; allow(): boolean }>();
  const guard = (id: string, message: unknown) => {
    if (!isEffectAuthorization(message)) return undefined;
    const ask = message.effectAuthorization, evidence = guards.get(ask.effectId);
    return ask.nodeId === id && !!evidence && evidence.until > Date.now() && evidence.key === shape(ask) &&
      options.connection(id)?.generation === evidence.generation && evidence.allow();
  };
  const send = (node: string, method: string, args: unknown, timeout = INSPECT_TIMEOUT) =>
    options.send(node, method, args, timeout);
  const profilesFor = (node: string, root: string, ref: string | null) => {
    const book = options.projects(), place = options.resolve(node, root);
    const project = place && book?.at(place.machine, place.path, true);
    return project && ref ? book?.releaseProfiles(project.id, ref) ?? [] : [];
  };
  async function remoteFacts(target: ChangeTarget, fields: Record<string, unknown>): Promise<RemoteFacts> {
    const input = { ...target, ...fields, block: options.block() };
    if (target.nodeId === "local") return options.hands().remoteFacts(input);
    if (!options.connection(target.nodeId)?.about?.delivery?.remoteFacts) return { ok: false, reason: "unsupported" };
    const got = await send(target.nodeId, REMOTE_FACTS, { v: 1, ...input }, 2 * INSPECT_TIMEOUT);
    if (!isRemoteFactsResult(got)) return { ok: false, reason: "unknown" };
    return got;
  }
  async function status(effectId: string, nodeId: string, stop = false): Promise<EffectReceipt> {
    if (stop) guards.delete(effectId);
    if (nodeId === "local") return stop ? await options.hands().stopEffect(effectId, nodeId) : options.hands().effectStatus(effectId, nodeId);
    const response = await send(nodeId, stop ? EFFECT_STOP : EFFECT_STATUS, { v: 1, effectId, nodeId });
    if (!isEffectReceipt(response, { effectId, nodeId })) return unknown(effectId, nodeId);
    if (response.permitted || response.state === "ended" || response.state === "notStarted") guards.delete(effectId);
    return response;
  }
  const planArgs = (plan: EffectPlan) => ({ v: 1, plan, block: options.block() });
  /** 只看提交。没连着、没回音的都算 offline，等连上再问。 */
  async function handover(target: ChangeTarget, fields: HandoverFields = {}): Promise<HandoverResult> {
    const ask: HandoverAsk = { v: 1, nodeId: target.nodeId, cwd: target.cwd, ...fields, block: options.block() };
    if (target.nodeId === "local") return options.hands().handover(ask);
    const about = options.connection(target.nodeId)?.about;
    if (!about) return { ok: false, reason: "offline" };
    if (!about.delivery?.handover) throw new Refused(`${options.resolve(target.nodeId, target.cwd)?.machine ?? "那台电脑"} 上的玄武是老版本，先更新那台再派改代码的活`);
    const got = await send(target.nodeId, HANDOVER, ask);
    return isHandoverResult(got, ask) ? got : { ok: false, reason: got === undefined ? "offline" : "unknown" };
  }
  return {
    guard, handover,
    async observe(target: ChangeTarget, facts: ChangeFacts, key?: string) {
      if (!facts.head || !facts.branch || !facts.hasRemote) return;
      const got = await remoteFacts(target, { remoteName: "origin", ref: facts.branch, oid: facts.head,
        ...(key ? { expectedTargetKey: key, observeOnly: true } : { resolveOnly: true }) });
      if (got.ok && got.identity.root === facts.root && got.identity.commonDir === facts.commonDir && got.identity.gitDir === facts.gitDir
        && got.target.ref === facts.branch && (!key || key === got.target.targetKey)) return { key: got.target.targetKey, address: got.target.displayAddress, head: got.remoteBefore };
    },
    async preflight(target: ChangeTarget, before: ChangeFacts, explain?: (why: string) => void) {
      const missing = (why: string) => { explain?.(why); return undefined; };
      if (!before.branch || !before.head) return missing("请先切到要推送的分支，确认已有提交");
      const branch = before.branch.replace(/^refs\/heads\//, ""), profiles = profilesFor(target.nodeId, before.root, before.branch);
      if (!profiles.length) return missing(`${branch}  旧任务缺少上线资料，请按这次的实际要求重新授权`);
      if (profiles.length !== 1) return missing(`${branch} 有多份上线资料，请先核对要发到哪个环境`);
      const profile = profiles[0];
      if (profile.ref !== before.branch || profile.trigger === "unknown") return missing(`${branch}  旧任务的上线方式还没核清，请重新授权`);
      if (profile.trigger !== "none" && !profile.riskAcknowledged) return missing(`${branch} 旧授权没有确认上线风险，请按这次的要求重新授权`);
      const found = await remoteFacts(target, { remoteName: profile.remoteName, ref: profile.ref, oid: before.head, expectedTargetKey: profile.targetKey });
      if (!found.ok || found.remoteBefore === undefined || found.identity.root !== before.root ||
        found.identity.gitDir !== before.gitDir || found.identity.commonDir !== before.commonDir) return missing(`没能核对 ${branch} 的远端地址和版本，请检查推送目标和执行机的访问权限`);
      const { remoteBefore, range, fastForward } = found;
      return { profile, remoteBefore, range, fastForward };
    },
    async resolve(project: number, remoteName: string) {
      const place = options.projects()?.place(project), nodeId = place && options.device(place.machine);
      if (!nodeId || !place) throw new Refused("先让放着这个项目的电脑连上");
      const target = { nodeId, cwd: place.project };
      const inspected = await options.inspect({ v: 1, probeId: crypto.randomUUID(), ...target, block: [], kind: "local" });
      if (!inspected.ok || inspected.kind !== "local" || !inspected.facts.branch || !inspected.facts.head) throw new Refused("先在项目的目标分支上打开一个已提交版本");
      const got = await remoteFacts(target, { remoteName, ref: inspected.facts.branch, oid: inspected.facts.head, resolveOnly: true });
      if (!got.ok || got.identity.root !== inspected.facts.root || got.identity.head !== inspected.facts.head) throw new Refused("没有核对到唯一、可登记的推送地址");
      return got.target;
    },
    effects(source: (id: string) => EffectSource | undefined): EffectsOptions {
      return {
        source,
        trusted: options.trusted,
        profile(input, kind) {
          const profiles = profilesFor(input.nodeId, input.repository.root, input.repository.branch);
          const profile = profiles.length === 1 ? profiles[0] : undefined;
          if (input.nodeId === "local") return profile;
          const cap = options.connection(input.nodeId)?.about?.delivery;
          if (cap?.v !== 1 || cap.attemptReceipts !== true || !Array.isArray(cap.effects) || !cap.effects.includes(kind) ||
            profile?.trigger === "auto" && !cap.effects.includes("deploy")) return undefined;
          return profile;
        },
        async facts(input, profile: ReleaseProfile, mode) {
          if (input.nodeId === "local") return options.hands().effectFacts(input, profile, mode);
          const found = await send(input.nodeId, EFFECT_FACTS, { v: 1, source: input, profile, mode, block: options.block() }, 2 * INSPECT_TIMEOUT);
          if (!isEffectObservation(found) || found.target.targetKey !== profile.targetKey || found.target.ref !== profile.ref) throw new Refused("原电脑没核实到这次交付的范围");
          return found;
        },
        look: handover,
        async prepare(plan) {
          if (plan.nodeId === "local") return options.hands().prepareEffect(plan);
          const found = await send(plan.nodeId, EFFECT_PREPARE, planArgs(plan), 2 * INSPECT_TIMEOUT);
          if (!isEffectPrepared(found)) throw new Refused("没有收到原电脑有效的准备回执");
          return found;
        },
        async start(ask, allow) {
          if (ask.nodeId === "local") return await options.hands().startEffect(ask, allow);
          const connection = options.connection(ask.nodeId), now = Date.now();
          for (const [id, permit] of guards) if (permit.until <= now) guards.delete(id);
          if (!connection || !allow() || guards.has(ask.effectId)) return unknown(ask.effectId, ask.nodeId);
          guards.set(ask.effectId, { key: shape(ask), generation: connection.generation, until: now + 30_000, allow });
          const found = await send(ask.nodeId, EFFECT_START, { v: 1, ...ask }, 2 * INSPECT_TIMEOUT);
          if (!isEffectReceipt(found, ask)) return unknown(ask.effectId, ask.nodeId);
          if (found.permitted || found.state === "ended" || found.state === "notStarted") guards.delete(ask.effectId);
          return found;
        },
        status,
        stop: (id, node) => status(id, node, true),
        async release(plan) {
          if (plan.nodeId === "local") return options.hands().release(plan);
          const found = await send(plan.nodeId, EFFECT_RELEASE, planArgs(plan));
          return isReleaseObservation(found) && (found.sourceOid === undefined || found.sourceOid === plan.oid)
            ? found : { state: "unknown", checks: {} };
        },
      };
    },
  };
}
