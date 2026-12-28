import { createHash } from "node:crypto";
import { Refused } from "../../turn.ts";
import type { InspectReason, InspectResult } from "../node/deliveryWire.ts";
import type { Store } from "../../db.ts";
import type { ChangeFacts } from "./changeTypes.ts";

export interface Candidate extends ChangeFacts { paths: string[]; mixed: string[]; /** 同一个作者上一轮留下、这一轮接着做的。 */ carried?: string[]; outbound?: "changed" | "unknown" | "unchanged" }
export const sameRepository = (one: ChangeFacts, other: ChangeFacts) => one.root === other.root && one.gitDir === other.gitDir
  && one.commonDir === other.commonDir && one.branch === other.branch && one.objectFormat === other.objectFormat;

const unseen: Record<Exclude<InspectReason, "notGit">, string> = {
  offline: "那台电脑没连着", unsupported: "仓库用了子模块、过滤器这类还不支持的设置", denied: "有位置或文件不让看，或者改动里像是有私钥",
  ambiguous: "提交号对得上不止一个", missingObject: "Git 仓库里缺东西，或者读不出来", changed: "核对的时候仓库又变了，等它停下来再试",
  tooLarge: "没提交的改动太多或太大，先提交或清掉一些", timeout: "读 Git 超时了", unknown: "没查出原因",
};
export function viewFacts(got: InspectResult): ChangeFacts {
  if (!got.ok) throw new Refused(got.reason === "notGit" ? "这里没有可核对的 Git 版本" : `没能完整核对工作区和暂存区：${unseen[got.reason]}`);
  if (got.kind !== "local" || got.facts.dirty === undefined || got.facts.hasRemote === undefined) throw new Refused("没有完整的工作区快照");
  const { recent: _recent, history: _history, ...facts } = got.facts;
  return { ...facts, dirty: got.facts.dirty, hasRemote: got.facts.hasRemote };
}
export const factsKey = ({ root, gitDir, commonDir, branch, objectFormat, head, dirty, hasRemote }: ChangeFacts) =>
  createHash("sha256").update(JSON.stringify([root, gitDir, commonDir, branch, objectFormat, head, dirty, hasRemote])).digest("hex");

export function candidateOf(before: ChangeFacts, after: ChangeFacts, paths: Set<string>, owned?: string[], carried: string[] = []) {
  const current = new Map(after.dirty.map(file => [file.path, file]));
  const old = new Map(before.dirty.map(file => [file.path, file]));
  const mixed = before.dirty.filter(file => !owned?.includes(file.path) && !carried.includes(file.path) &&
    (paths.has(file.path) || JSON.stringify(file) !== JSON.stringify(current.get(file.path)))).map(file => file.path);
  for (const file of after.dirty) if (JSON.stringify(file) !== JSON.stringify(old.get(file.path))) paths.add(file.path);
  for (const path of carried) if (current.has(path)) paths.add(path);
  return { ...after, paths: [...paths].sort(), mixed, ...(carried.length ? { carried } : {}) };
}

/** 作者上一轮停在半路时留下的改动，从那以后没人再动过的，还算它的，不当成主人的。 */
export function carriedOver(store: Store, previous: string, before: ChangeFacts): string[] {
  const row = store.get<{ snapshot_json: string }>(`select c.snapshot_json from deliveries d join delivery_candidates c on c.candidate_id=d.candidate_id
    where d.kind='change' and d.job_id=?`, Number(previous.slice(1)));
  if (!row) return [];
  const left = JSON.parse(row.snapshot_json) as Candidate;
  const same = (path: string) => { const file = left.dirty.find(one => one.path === path); return !!file && JSON.stringify(file) === JSON.stringify(before.dirty.find(one => one.path === path)); };
  return [...new Set([...left.paths, ...left.carried ?? []])].filter(path => !left.mixed.includes(path) && same(path));
}

/** 补做前用最近一版防止覆盖，验收范围和主人原有的改动始终从本轮第一次开工算。 */
export function originalFacts(store: Store, row: { delivery_id: string; rev: number }): ChangeFacts | undefined {
  const initial = store.get("select baseline_json from delivery_attempts where delivery_id=? and rev=? order by rowid limit 1", row.delivery_id, row.rev);
  return initial?.baseline_json ? JSON.parse(initial.baseline_json) : undefined;
}
