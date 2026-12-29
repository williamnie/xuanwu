import { createHash } from "node:crypto";
import { listed } from "../codeReport.ts";
import { unread } from "../delivery/changeEvidence.ts";
import { packTrouble } from "../delivery/shipping.ts";
import type { EffectObservation, EffectPlan, EffectSource, EffectsOptions, ReleaseProfile } from "../delivery/effectTypes.ts";
import { Refused } from "../../turn.ts";
import type { InspectResult } from "./deliveryWire.ts";
import type { HandoverResult } from "./handover.ts";
import { gitAt } from "./inspectTarget.ts";
import { readRemoteFacts } from "./remoteFacts.ts";

export interface BoundEffectOptions {
  inspect(input: unknown): Promise<InspectResult>;
  /** 只看提交，和目录里还有什么没提交。 */
  handover(input: unknown): Promise<HandoverResult>;
  fixture?(path: string): boolean;
  networkHome: string;
  block(): string[];
  strictAuthor(plan: EffectPlan): boolean;
}

export async function effectFacts(
  source: Pick<EffectSource, "nodeId" | "cwd" | "oid" | "basis" | "repository">,
  profile: ReleaseProfile, options: BoundEffectOptions, mode: "plan" | "verify",
): ReturnType<EffectsOptions["facts"]> {
  const { nodeId, cwd, oid, basis, repository } = source;
  const ask = { nodeId, cwd, block: options.block(), remoteName: profile.remoteName,
    ref: profile.ref, oid, expectedTargetKey: profile.targetKey };
  const remote = await readRemoteFacts(mode === "verify" ? { ...ask, observeOnly: true } : { ...ask, originOid: basis }, options);
  if (!remote.ok || remote.remoteBefore === undefined) throw new Refused("没能在已登记的实际地址核清远端分支");
  const { head, ...where } = remote.identity;
  if (where.root !== repository.root || where.gitDir !== repository.gitDir || where.commonDir !== repository.commonDir) {
    throw new Refused("读取的不是开工时那个仓库");
  }
  return { target: remote.target, repository: where, head, remoteBefore: remote.remoteBefore,
    range: remote.range ?? [], authorRange: remote.authorRange ?? [], fastForward: remote.fastForward === true, strictAuthor: true };
}

export async function prepareEffectFacts(plan: EffectPlan, options: BoundEffectOptions): Promise<EffectObservation> {
  if (!options.strictAuthor(plan)) throw new Refused("原作者的会话或执行策略接不上");
  const facts = await effectFacts({ ...plan, basis: plan.remoteBefore ?? plan.oid }, plan.profile, options, "plan");
  if (!options.strictAuthor(plan)) throw new Refused("原作者的会话或执行策略已经变了");
  if (plan.kind !== "deploy") return facts;
  const scope = plan.profile.build?.paths, { oid } = plan;
  if (!scope?.length || facts.remoteBefore !== oid) throw new Refused("还没有可核对的打包范围或远端版本");
  const seen = await options.handover({ v: 1, nodeId: plan.nodeId, cwd: plan.cwd, block: options.block(), within: scope });
  // 没提交的在打包范围外头，不会进包，开卡时已经列给主人看过。
  const why = seen.ok ? packTrouble(oid, seen) : unread(seen.reason);
  if (why) throw new Refused(why);
  if (seen.ok && !seen.within) throw new Refused("没看成要打包的地方有没有没提交的文件，先别上");
  const { root, gitDir } = facts.repository, listing = (await gitAt(root, gitDir)(["ls-tree", "-r", "-z", oid, "--", ...scope]))!;
  const files = listing.toString("utf8").split("\0").filter(Boolean).map(row => row.slice(row.indexOf("\t") + 1));
  const lost = scope.filter(place => !files.some(path => path === place || path.startsWith(`${place}/`)));
  if (lost.length) throw new Refused(`要打包的 ${listed(lost)} 在这一版里没有`);
  return { ...facts, build: { clean: true, inputs: scope, extras: [], digest: createHash("sha256").update(listing).digest("hex") } };
}
