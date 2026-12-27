import type { ChangeAuthor } from "./changeTypes.ts";
import type { GitIdentity } from "../node/deliveryWire.ts";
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
}
export interface EffectObservation {
  target: RemoteTarget; repository: EffectRepo; head: string | null; remoteBefore: string | null;
  range: string[]; fastForward: boolean; strictAuthor: boolean;
  build?: { clean: boolean; inputs: string[]; extras: string[]; digest: string };
}
export interface EffectPrepared { prepareId: string; factsDigest: string; expiresAt: number }
export interface EffectStart {
  effectId: string; nodeId: string; prepareId: string; factsDigest: string; gateRef: string; expiresAt: number;
}
export interface EffectReceipt {
  effectId: string; nodeId: string;
  state: "notStarted" | "accepted" | "running" | "ended" | "unknown";
  observedAt: number; stopped?: boolean; reason?: string;
}
export interface ReleaseObservation {
  runId?: string; sourceOid?: string; state: "pending" | "running" | "failed" | "succeeded" | "unknown";
  servedVersion?: string; checks: Record<string, boolean>;
}
