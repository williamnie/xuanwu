import type { GitIdentity, InspectFile, InspectResult } from "../node/deliveryWire.ts";

export interface ReviewTarget { nodeId: string; cwd: string; authorAgent?: string }
export interface ReviewInput {
  source: "chat" | "session" | "change" | "followup";
  sourceKey: string;
  subjectKey?: string;
  todoId?: number;
  todoRev?: number;
  target: ReviewTarget;
  expected?: Pick<GitIdentity, "root" | "gitDir" | "commonDir" | "branch" | "objectFormat">;
  oid: string;
  base?: string;
  paths: string[];
  requirements: string[];
  requestedAgent?: string;
}
export interface ReviewLink {
  deliveryId: string;
  rev: number;
  attemptId: string;
  nodeId: string;
  jobRef: string;
}
export interface ReviewTask {
  link: ReviewLink;
  candidateId: string;
  cwd: string;
  repository: Pick<GitIdentity, "root" | "gitDir" | "commonDir" | "objectFormat">;
  oid: string;
  base?: string;
  scope: string[];
  files: InspectFile[];
  before: InspectFile[];
  requirements: string[];
  authorAgent?: string;
  requestedAgent?: string;
}
export interface ReviewFinding { text: string; path: string; line: number; side?: "base" }
export interface ReviewReport { findings: ReviewFinding[]; unchecked: string[] }
export type ReviewReceipt = { link: ReviewLink } & (
  | { state: "running" | "unknown" | "stopped" }
  | { state: "done"; result: ReviewReport }
  | { state: "failed"; reason: string }
);
export interface ReviewTransport {
  inspectTarget(input: unknown, signal?: AbortSignal): Promise<InspectResult>;
  startReview(task: ReviewTask): Promise<ReviewReceipt>;
  reviewStatus(link: ReviewLink): Promise<ReviewReceipt>;
  stopReview(link: ReviewLink): Promise<ReviewReceipt>;
}
