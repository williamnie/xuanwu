import type { DirtyFile, GitIdentity, InspectResult } from "../node/deliveryWire.ts";
import type { HandoverFields, HandoverResult, LooseFile } from "../node/handover.ts";
import type { ReleaseProfile } from "./effectTypes.ts";
import type { ChangeReceipt, ChangeStart } from "../node/deliveryChangeWire.ts";
import type { ReviewLink } from "./reviewTypes.ts";

export type ChangeLimit = "local" | "commit" | "push" | "deploy";
/** 开工时的样子。dirty 只有接手和复测才逐个文件比；别的活只记没提交的名字，用来告诉主人，不用来挡。 */
export type ChangeFacts = GitIdentity & {
  remoteKey?: string; remoteAddress?: string; hasRemote: boolean; dirty?: DirtyFile[]; loose?: LooseFile[]; looseTotal?: number; at?: number;
  /** 补做开工时核实的远端分支。null 表示分支尚不存在，缺省表示没有核实。 */
  remoteBefore?: string | null;
  /** 这件活的提交从哪个往后算，null 是从头。 */ base?: string | null; /** 这一轮开工时，base 往后已经有的提交。 */ seen?: string[];
  /** 里头前几轮已经认下、算这件活的。 */ own?: string[]; /** 上一轮留在目录里、还没提交的。 */ half?: string[];
};
export interface ChangeTarget { nodeId: string; cwd: string }
export interface Preflight { profile: ReleaseProfile; remoteBefore: string | null; range?: string[]; fastForward?: boolean }
export interface ChangeTransport {
  collaborate?: import("../../collaboration/commands.ts").Collaborate;
  /** 只用来认同一目录，执行和授权仍用原路径。 */
  changePath?(nodeId: string, cwd: string): string;
  bindChangeNode?(lookup: (job: string) => string | undefined): void;
  transferIssueImage?(nodeId: string, path: string, log: import("../../package.ts").Log, active: () => boolean): Promise<string>;
  changeTarget(args: Record<string, unknown>): ChangeTarget;
  /** 主人给这个项目定的：用谁、什么模型、想多深。 */
  changeDefaults?(target: ChangeTarget): import("../code.ts").Usual | undefined;
  inspectTarget(input: unknown, signal?: AbortSignal): Promise<InspectResult>;
  /** 只看提交，和目录里还有什么没提交。那台的玄武太老就直接抛错。 */
  changeHandover(target: ChangeTarget, fields?: HandoverFields): Promise<HandoverResult>;
  /** facts.head 这个提交要是推上去会怎样。没登记、没查成就不返回。 */
  changePreflight?(target: ChangeTarget, facts: ChangeFacts, explain?: (why: string) => void): Promise<Preflight | undefined>;
  /** 在原执行机读实际推送目标。不传 key 只解析地址指纹，传入指纹才查远端版本。 */
  changeRemote?(target: ChangeTarget, facts: ChangeFacts, key?: string): Promise<{ key: string; address: string; head?: string | null } | undefined>;
  remoteChanges?: {
    supports(nodeId: string): boolean;
    start(input: ChangeStart): Promise<ChangeReceipt>;
    status(link: ReviewLink): Promise<ChangeReceipt>;
    pausedStatus?(link: ReviewLink): Promise<ChangeReceipt>;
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
  send?: "push" | "deploy";
  shipOnly?: true;
}
export interface OriginalSessionGuard { id: string; agent: string; checkpoint: string }
export interface ChangeAuthor { jobRef: string; agent: string; thread: string; requireSession?: true }
export interface ChangeObservation {
  thread?: string;
  agent?: string;
  ran?: { command: string; code: number | null };
}
