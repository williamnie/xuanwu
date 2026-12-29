import { createHash } from "node:crypto";
import { Refused } from "../../turn.ts";
import type { InspectReason, InspectResult } from "../node/deliveryWire.ts";
import type { Store } from "../../db.ts";
import type { HandedCommit } from "../node/handover.ts";
import type { ChangeFacts } from "./changeTypes.ts";

/** 交上来的这一版。平常的活只认 commits；接手和复测不提交，照旧逐个文件比，用 dirty 和 mixed。 */
export interface Candidate extends ChangeFacts {
  paths: string[];
  /** 这件活自己的提交，旧的在前。以前的记录没有。 */ commits?: HandedCommit[]; /** 同一段时间里别人的。 */ others?: HandedCommit[];
  /** 它没报提交号，commits 是程序按时间列的。 */ unnamed?: true; /** 它报了可是对不上的。 */ missing?: string[]; /** 它说没提交的原因。 */ uncommitted?: string;
  /** 开工时有、现在不见了的提交有几个。 */ lost?: number; /** 目录现在打开的不是 branch 那个分支，是哪个。 */ open?: string | null;
  /** 没提交的里头，这段时间动过的，和开工以前就在的。 */ leftovers?: string[]; already?: string[];
  mixed?: string[];
  /** 查到的远端版本与本地开工时和交付时都不同。 */ otherRemoteHead?: string;
  /** 远端：changed 是这件活的提交已经在上面了，moved 是别人推的。 */ outbound?: "changed" | "moved" | "unknown" | "unchanged";
}
export const sameRepository = (one: ChangeFacts, other: ChangeFacts) => one.root === other.root && one.gitDir === other.gitDir
  && one.commonDir === other.commonDir && one.branch === other.branch && one.objectFormat === other.objectFormat;

const unseen: Record<Exclude<InspectReason, "notGit">, string> = {
  offline: "那台电脑没连着", unsupported: "仓库用了子模块、过滤器这类还不支持的设置", denied: "有位置或文件不让看，或者改动里像是有私钥",
  ambiguous: "提交号对得上不止一个", missingObject: "Git 仓库里缺东西，或者读不出来", changed: "核对的时候仓库又变了，等它停下来再试",
  tooLarge: "没提交的改动太多或太大，先提交或清掉一些", timeout: "读 Git 超时了", unknown: "没查出原因",
};
/** 只看提交那一份没读成，照原因说。 */
export const unread = (reason: InspectReason) => reason === "notGit" ? "这里没有可核对的 Git 版本" : `没读到这个仓库的提交：${reason === "unsupported" ? "Git 太老，或者设置还不支持" : reason === "tooLarge" ? "东西太多" : unseen[reason]}`;
export type ExactFacts = ChangeFacts & { dirty: NonNullable<ChangeFacts["dirty"]> };
export function viewFacts(got: InspectResult): ExactFacts {
  if (!got.ok) throw new Refused(got.reason === "notGit" ? "这里没有可核对的 Git 版本" : `没能完整核对工作区和暂存区：${unseen[got.reason]}`);
  if (got.kind !== "local" || got.facts.dirty === undefined || got.facts.hasRemote === undefined) throw new Refused("没有完整的工作区快照");
  const { recent: _recent, history: _history, ...facts } = got.facts;
  return { ...facts, dirty: got.facts.dirty, hasRemote: got.facts.hasRemote };
}
export const factsKey = ({ root, gitDir, commonDir, branch, objectFormat, head, dirty, hasRemote }: ChangeFacts) =>
  createHash("sha256").update(JSON.stringify([root, gitDir, commonDir, branch, objectFormat, head, dirty, hasRemote])).digest("hex");

export function candidateOf(before: ExactFacts, after: ExactFacts, owned?: string[]) {
  const paths = new Set<string>();
  const current = new Map(after.dirty.map(file => [file.path, file]));
  const old = new Map(before.dirty.map(file => [file.path, file]));
  const mixed = before.dirty.filter(file => !owned?.includes(file.path) && JSON.stringify(file) !== JSON.stringify(current.get(file.path))).map(file => file.path);
  for (const file of after.dirty) if (JSON.stringify(file) !== JSON.stringify(old.get(file.path))) paths.add(file.path);
  return { ...after, paths: [...paths].sort(), mixed };
}

/** 验收范围始终从第一次开工算，补做几轮都一样。 */
export function originalFacts(store: Store, row: { delivery_id: string; rev: number }): ChangeFacts | undefined {
  const initial = store.get("select baseline_json from delivery_attempts where delivery_id=? and rev=? order by rowid limit 1", row.delivery_id, row.rev);
  return initial?.baseline_json ? JSON.parse(initial.baseline_json) : undefined;
}
