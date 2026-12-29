import type { GitIdentity } from "../node/deliveryWire.ts";
import type { HandedCommit, Handover, HandoverFields } from "../node/handover.ts";

/** 考题里的假仓库：一个分支上从旧到新的几个提交，照问法切一段回话，跟真去读仓库答的一样。 */
export function fakeHandover(repository: Omit<GitIdentity, "head">, line: Array<Partial<HandedCommit> & { oid: string }>, fields: HandoverFields = {}, more: Partial<Handover> = {}): Handover {
  const all = line.map((one): HandedCommit => ({ subject: "", paths: [], ...one })), place = (oid: string) => all.findIndex(one => one.oid === oid);
  const head = all.at(-1)?.oid ?? null, tip = fields.tip ?? head, end = tip === null ? -1 : place(tip), from = fields.base ? place(fields.base) : -1;
  const commits = fields.base === undefined ? [] : all.slice(from + 1, end + 1);
  return {
    ok: true, at: 1, hasRemote: true, repository: { ...repository, head }, tip, commits, total: commits.length, loose: [], looseTotal: 0,
    ...(fields.base && from > end ? { lost: from - end } : {}), ...(fields.tip && fields.branch ? { on: end >= 0 } : {}), ...(fields.scan ? { keys: [] } : {}),
    ...(fields.within ? { within: [] } : {}), ...more,
  };
}
