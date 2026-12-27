import type { ChangeFacts, ChangeTarget } from "../delivery/changeTypes.ts";
import type { EffectsOptions, EffectSource, ReleaseProfile } from "../delivery/effectTypes.ts";
import { Refused } from "../../turn.ts";
import type { Hands } from "./hands.ts";

export function localEffects(options: {
  hands: Hands; source(id: string): EffectSource | undefined; trusted(id: string): boolean;
  profile(root: string, ref: string | null): ReleaseProfile | undefined;
}): EffectsOptions {
  const { hands } = options;
  const local = (id: string) => { if (id !== "local") throw new Refused("这台节点还不能执行这一步交付"); };
  return {
    source: options.source,
    trusted: options.trusted,
    profile: source => source.nodeId === "local" ? options.profile(source.repository.root, source.repository.branch) : undefined,
    facts(source, profile, mode) { local(source.nodeId); return hands.effectFacts(source, profile, mode); },
    prepare(plan) { local(plan.nodeId); return hands.prepareEffect(plan); },
    async start(ask, allow) { local(ask.nodeId); return await hands.startEffect(ask, allow); },
    async status(id, nodeId) { local(nodeId); return hands.effectStatus(id, nodeId); },
    async stop(id, nodeId) { local(nodeId); return await hands.stopEffect(id, nodeId); },
  };
}

export async function preflightChange(hands: Hands, target: ChangeTarget, before: ChangeFacts, profile?: ReleaseProfile) {
  if (target.nodeId !== "local" || !profile || !before.head || profile.ref !== before.branch
      || profile.trigger !== "none" && !profile.riskAcknowledged) return undefined;
  const found = await hands.remoteFacts({
    ...target, block: [], remoteName: profile.remoteName, ref: profile.ref, oid: before.head, expectedTargetKey: profile.targetKey,
  });
  if (!found.ok || found.remoteBefore === undefined || found.identity.root !== before.root) return undefined;
  return { profile, remoteBefore: found.remoteBefore };
}
