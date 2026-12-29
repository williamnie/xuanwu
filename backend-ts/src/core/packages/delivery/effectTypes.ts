import type { ChangeAuthor } from "./changeTypes.ts";
import type { ChangeLimit } from "./changeTypes.ts";
import type { GitIdentity } from "../node/deliveryWire.ts";
import type { HandoverFields, HandoverResult } from "../node/handover.ts";
import type { RemoteTarget } from "../node/remoteFacts.ts";

export type EffectKind = "push" | "deploy";
export type EffectRepo = Omit<GitIdentity, "head">;
export interface ReleaseProfile {
  projectId: number;
  revision: number;
  remoteName: string;
  targetKey: string;
  ref: string;
  trigger: "none" | "auto" | "manual" | "unknown";
  environment?: string;
  riskAcknowledged?: boolean;
  build?: { paths: string[] };
  verify?: { adapter: string; resource: string; checks: string[] };
}
export interface EffectPlan {
  effectId: string; deliveryId: string; rev: number; attemptId: string; candidateId: string;
  nodeId: string; nodeJobRef: string; cwd: string; repository: EffectRepo;
  author: ChangeAuthor; kind: EffectKind; oid: string; target: RemoteTarget;
  remoteName: string; remoteBefore: string | null; range: string[]; authorRange: string[];
  profile: ReleaseProfile;
  nodeBlock?: string[];
}
export interface EffectObservation {
  target: RemoteTarget; repository: EffectRepo; head: string | null; remoteBefore: string | null;
  range: string[]; fastForward: boolean; strictAuthor: boolean;
  build?: { clean: boolean; inputs: string[]; extras: string[]; digest: string };
}
export interface EffectPrepared { prepareId: string; factsDigest: string; expiresAt: number; nodeNow?: number }
export interface EffectStart {
  effectId: string; nodeId: string; prepareId: string; factsDigest: string; gateRef: string; expiresAt: number;
}
export interface EffectReceipt {
  effectId: string; nodeId: string;
  state: "notStarted" | "accepted" | "running" | "ended" | "unknown";
  observedAt: number; stopped?: boolean; reason?: string;
  permitted?: boolean;
}
export interface ReleaseObservation {
  runId?: string; sourceOid?: string; state: "pending" | "running" | "failed" | "succeeded" | "unknown";
  servedVersion?: string; checks: Record<string, boolean>;
}
export interface EffectSource {
  deliveryId: string; version: string; rev: number; candidateId: string; attemptId: string;
  nodeId: string; cwd: string; oid: string; basis: string;
  limit: ChangeLimit; author: ChangeAuthor; repository: EffectRepo;
  profileRevision?: number;
  todoId?: number;
  askBeforeShip?: boolean;
  onlyEffect?: EffectKind;
}
export interface EffectsOptions {
  source(id: string): EffectSource | undefined;
  profile(source: EffectSource, kind: EffectKind): ReleaseProfile | undefined;
  trusted(device: string): boolean;
  facts(source: EffectSource, profile: ReleaseProfile, mode: "plan" | "verify"): Promise<EffectObservation & { authorRange: string[] }>;
  /** 看一眼仓库：提交还在不在、叫什么、目录里还有什么没提交。 */
  look(source: Pick<EffectSource, "nodeId" | "cwd">, fields: HandoverFields): Promise<HandoverResult>;
  prepare(plan: EffectPlan): Promise<EffectPrepared>;
  start(ask: EffectStart, allow: () => boolean): Promise<EffectReceipt>;
  status(effectId: string, nodeId: string): Promise<EffectReceipt>;
  stop(effectId: string, nodeId: string): Promise<EffectReceipt>;
  release?(plan: EffectPlan): Promise<ReleaseObservation>;
  acknowledgeRisk?(profile: Pick<ReleaseProfile, "projectId" | "ref" | "targetKey" | "environment" | "revision">, device: string): boolean;
}
