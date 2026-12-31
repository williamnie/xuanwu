import type { Basis, Judgment, MatterSnapshot, ReduceMatter } from "../contracts.ts";
import { materials, type Materials } from "./evidence.ts";
import { groupChanges, update } from "./obligations.ts";

function applicable(s: MatterSnapshot, j: Judgment, m: Materials) {
  if (s.state !== "open") {
    m.missing.add(s.state === "paused" ? "事项已暂停，请等主人明确恢复" : "事项已结束，只记录补充证据");
    return false;
  }
  // 意图按快照的追加顺序读取。提议不改范围，已采纳的新版须等集成层提供新版快照。
  let paused = false;
  let withdrawn = false;
  for (const i of s.intents) {
    if (i.operation === "suggest") continue;
    if (i.rev > s.rev) {
      m.hold(i.basis, "需求已变化，请按新版本重新判断");
      return false;
    }
    const fact = m.get(i.basis);
    if (i.rev === s.rev && !fact) {
      m.hold(i.basis, "请核实本版需求变化的依据");
      return false;
    }
    if (i.operation === "pause") paused = true;
    if (i.operation === "resume" && fact?.origin === "owner" && fact.actorKey === i.proposerKey) paused = false;
    if (i.rev === s.rev && i.operation === "withdraw") withdrawn = true;
    if (i.rev === s.rev && i.operation === "adopt") withdrawn = false;
  }
  if (paused || withdrawn) {
    m.missing.add(paused ? "主人已叫停，请等主人明确恢复" : "需求已撤回，请核实仍在执行的动作");
    return false;
  }
  if (j.choice === "attach" && j.candidates.length === 1 && j.candidates[0] === s.matterId) return true;
  if (j.choice === "create" && !s.obligations.length && !s.decidedSeq) return true;
  m.missing.add(j.choice === "relate" ? "仅关联，不共用验收和通知" : "请先核实这次请求属于哪件事");
  return false;
}

export const reduceMatter: ReduceMatter = (snapshot, facts, judgment) => {
  const m = materials(snapshot, facts, judgment);
  if (m.status === "invalid") return m;
  const { v, matterId, rev, lastSeq, decidedSeq, watermarks } = snapshot;
  const basis: Basis = { v, matterId, rev, lastSeq, decidedSeq, watermarks };
  let obligations = [...snapshot.obligations];
  if (applicable(snapshot, judgment, m)) {
    const result = groupChanges(snapshot, judgment, m);
    if (result.status === "invalid") return result;
    obligations = result.groups.map(group => update(group, snapshot, judgment, m));
    if (!obligations.length) m.missing.add("请确认需要交付的结果和当事人");
  } else if (judgment.choice !== "ignore" && judgment.choice !== "relate") {
    for (const e of m.events) if (e.status === "pending") m.pending.add(e.seq);
  }
  obligations.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const pendingSeqs = [...new Set([...m.pending, ...m.unread])].sort((a, b) => a - b);
  if (pendingSeqs.length) m.missing.add(`请复查尚未处理的事件（${pendingSeqs.join("、")}）`);
  const missing = [...m.missing];
  return { status: "ok", decision: { basis, judgment, obligations, pendingSeqs, missing, canClose: !missing.length } };
};
