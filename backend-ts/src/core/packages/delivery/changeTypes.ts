import type { DirtyFile, GitIdentity, InspectResult } from "../node/deliveryWire.ts";
import type { ReleaseProfile } from "./effectTypes.ts";
import type { ChangeReceipt, ChangeStart } from "../node/deliveryChangeWire.ts";
import type { ReviewLink } from "./reviewTypes.ts";

export type ChangeLimit = "local" | "commit" | "push" | "deploy";
export type ChangeFacts = GitIdentity & { dirty: DirtyFile[]; hasRemote: boolean };
export interface ChangeTarget { nodeId: string; cwd: string }
export interface ChangeTransport {
  transferIssueImage?(nodeId: string, path: string, log: import("../../package.ts").Log, active: () => boolean): Promise<string>;
  changeTarget(args: Record<string, unknown>): ChangeTarget;
  /** 主人给这个项目定的：用谁、什么模型、想多深。 */
  changeDefaults?(target: ChangeTarget): import("../code.ts").Usual | undefined;
  inspectTarget(input: unknown, signal?: AbortSignal): Promise<InspectResult>;
  changePreflight?(target: ChangeTarget, before: ChangeFacts): Promise<{ profile: ReleaseProfile; remoteBefore: string | null } | undefined>;
  remoteChanges?: {
    supports(nodeId: string): boolean;
    start(input: ChangeStart): Promise<ChangeReceipt>;
    status(link: ReviewLink): Promise<ChangeReceipt>;
    stop(link: ReviewLink): Promise<ChangeReceipt>;
  };
}
export interface ChangeBinding {
  deliveryId: string;
  rev: number;
  attemptId: string;
  nodeId: string;
  before: ChangeFacts;
  limit: ChangeLimit;
  author?: ChangeAuthor;
}
export interface OriginalSessionGuard { id: string; agent: string; checkpoint: string }
export interface ChangeAuthor { jobRef: string; agent: string; thread: string }
export interface ChangeObservation {
  thread?: string;
  agent?: string;
  ran?: { command: string; code: number | null };
}
