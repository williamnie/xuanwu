import type { GitIdentity, InspectFile, InspectResult } from "../node/deliveryWire.ts";

export interface ReviewTarget { nodeId: string; cwd: string; authorAgent?: string }
/** 程序从本次交付派生，只有节点持有真实的评审会话号。 */
export interface DeepReview {
  series: string;
  own?: string[];
  goal: string;
  previous?: string;
  previousOid?: string;
  focus?: string;
  authorThread?: string;
}
/** 仅中枢本机能根据主人本轮明确授权核对旧会话，不能下发到子节点。 */
export interface LocalReviewer { issue: number; thread: string }
export interface ReviewInput {
  localReviewer?: LocalReviewer;
  deep?: DeepReview;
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
  localReviewer?: LocalReviewer;
  /** 仅由节点查本地 Git 填入，不接受网络传值。 */
  deepPaths?: string[];
  deep?: DeepReview;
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
export interface ReviewFinding {
  text: string; path: string; line: number; side?: "base";
  severity?: "blocking" | "suggestion"; confidence?: "confirmed" | "uncertain";
}
/** text 是本次评审原话。旧版回执保留经过路径和行号校验的结构化意见。 */
export interface ReviewReport { text?: string; findings: ReviewFinding[]; unchecked: string[] }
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
