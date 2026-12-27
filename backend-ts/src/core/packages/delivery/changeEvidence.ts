import { createHash } from "node:crypto";
import { Refused } from "../../turn.ts";
import type { InspectResult } from "../node/deliveryWire.ts";
import type { Store } from "../../db.ts";
import type { ChangeFacts } from "./changeTypes.ts";

export interface Candidate extends ChangeFacts { paths: string[]; mixed: string[]; outbound?: "changed" | "unknown" | "unchanged" }
export const sameRepository = (one: ChangeFacts, other: ChangeFacts) => one.root === other.root && one.gitDir === other.gitDir
  && one.commonDir === other.commonDir && one.branch === other.branch && one.objectFormat === other.objectFormat;

export function viewFacts(got: InspectResult): ChangeFacts {
  if (!got.ok) throw new Refused(got.reason === "notGit" ? "这里没有可核对的 Git 版本" : "没能完整核对工作区和暂存区");
  if (got.kind !== "local" || got.facts.dirty === undefined || got.facts.hasRemote === undefined) throw new Refused("没有完整的工作区快照");
  const { recent: _recent, history: _history, ...facts } = got.facts;
  return { ...facts, dirty: got.facts.dirty, hasRemote: got.facts.hasRemote };
}
export const factsKey = ({ root, gitDir, commonDir, branch, objectFormat, head, dirty, hasRemote }: ChangeFacts) =>
  createHash("sha256").update(JSON.stringify([root, gitDir, commonDir, branch, objectFormat, head, dirty, hasRemote])).digest("hex");

export function candidateOf(before: ChangeFacts, after: ChangeFacts, paths: Set<string>, owned?: string[]) {
  const current = new Map(after.dirty.map(file => [file.path, file]));
  const old = new Map(before.dirty.map(file => [file.path, file]));
  const mixed = before.dirty.filter(file => !owned?.includes(file.path) &&
    (paths.has(file.path) || JSON.stringify(file) !== JSON.stringify(current.get(file.path)))).map(file => file.path);
  for (const file of after.dirty) if (JSON.stringify(file) !== JSON.stringify(old.get(file.path))) paths.add(file.path);
  return { ...after, paths: [...paths].sort(), mixed };
}

/** 补做前用最近一版防止覆盖，验收范围和主人原有的改动始终从本轮第一次开工算。 */
export function originalFacts(store: Store, row: { delivery_id: string; rev: number }): ChangeFacts | undefined {
  const initial = store.get("select baseline_json from delivery_attempts where delivery_id=? and rev=? order by rowid limit 1", row.delivery_id, row.rev);
  return initial?.baseline_json ? JSON.parse(initial.baseline_json) : undefined;
}
