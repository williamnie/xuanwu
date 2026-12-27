import type { DirtyFile, GitIdentity, InspectResult } from "../node/deliveryWire.ts";

export type ChangeLimit = "local" | "commit" | "push" | "deploy";
export type ChangeFacts = GitIdentity & { dirty: DirtyFile[]; hasRemote: boolean };
export interface ChangeTarget { nodeId: string; cwd: string }
export interface ChangeTransport {
  changeTarget(args: Record<string, unknown>): ChangeTarget;
  inspectTarget(input: unknown, signal?: AbortSignal): Promise<InspectResult>;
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
export interface ChangeAuthor { jobRef: string; agent: string; thread: string }
export interface ChangeObservation {
  thread?: string;
  agent?: string;
  ran?: { command: string; code: number | null };
}
