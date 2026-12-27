import { createHash, randomUUID } from "node:crypto";
import type { EffectObservation, EffectPlan, EffectSource, EffectsOptions, ReleaseProfile } from "../delivery/effectTypes.ts";
import { Refused } from "../../turn.ts";
import type { InspectResult } from "./deliveryWire.ts";
import { gitAt } from "./inspectTarget.ts";
import { readRemoteFacts } from "./remoteFacts.ts";

export interface BoundEffectOptions {
  inspect(input: unknown): Promise<InspectResult>;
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
  const scope = plan.profile.build?.paths;
  if (!scope?.length || facts.remoteBefore !== plan.oid) throw new Refused("还没有可核对的打包范围或远端版本");
  const ask = { v: 1, probeId: randomUUID(), nodeId: plan.nodeId, cwd: plan.cwd, block: options.block() };
  const local = await options.inspect({ ...ask, kind: "local", includeDirty: true });
  if (!local.ok || local.kind !== "local" || local.facts.head !== plan.oid || !local.facts.dirty || local.facts.dirty.length) {
    throw new Refused("打包目录不是干净的待上线版本");
  }
  const git = gitAt(facts.repository.root, facts.repository.gitDir);
  const ignored = (await git(["ls-files", "--others", "--ignored", "--exclude-standard", "-z"]))!;
  if (ignored.length) throw new Refused("打包目录有未核准的忽略文件");
  const files = await options.inspect({ ...ask, kind: "candidate", oid: plan.oid, paths: scope });
  if (!files.ok || files.kind !== "candidate" || files.facts.head !== plan.oid || files.facts.root !== facts.repository.root) {
    throw new Refused("没能核实打包文件");
  }
  const digest = createHash("sha256").update(JSON.stringify(files.facts.files.map(({ path, mode, blob }) => [path, mode, blob]))).digest("hex");
  return { ...facts, build: { clean: true, inputs: files.facts.scope, extras: [], digest } };
}
