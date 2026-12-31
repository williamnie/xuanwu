import { matchesTarget, belongs } from "../binding.ts";
import type { Address, Evidence, Fact, Judgment, MatterSnapshot, Obligation } from "../contracts.ts";
import { confirmed, key, type Materials, reference, sameTarget } from "./evidence.ts";

type Change = Judgment["changes"][number];
type Group = { obligation: Obligation; changes: Change[] };

function outgoing(f: Fact, target: Address) {
  return f.kind === "chat" && f.direction === "outgoing" && (f.origin === "owner" || f.origin === "delegated")
    && f.source === target.source && f.accountKey === target.accountKey && f.recipientKey === target.recipientKey;
}

function addressed(f: Fact, target: Address) {
  return f.kind === "chat" && f.direction === "incoming" && f.origin === "other"
    && f.source === target.source && f.accountKey === target.accountKey && f.actorKey === target.recipientKey;
}

// B0 的 evidence 只存原件引用。每条正式通知在结论中占一行，兼容之前的单条结论。
// 不从发言内容、引用顺序或“已通知”状态反推用途，旧结论不明确时等重新判断。
function noticeBasis(rev: number, seq: number, e: Evidence) {
  const part = e.segmentId === undefined ? "" : `的分句「${e.segmentId.replaceAll("\\", "\\\\").replaceAll("\n", "\\n")}」`;
  return `第 ${rev} 版的通知依据是第 ${seq} 条事件${part}`;
}

function pendingReceiptBasis(rev: number, seq: number) {
  return `第 ${rev} 版的通知回执待核对，见第 ${seq} 条事件`;
}

function isNotice(f: Fact, target: Address, rev: number) {
  return outgoing(f, target) || (f.kind === "receipt" && f.rev === rev && f.state === "sent"
    && !!f.actionRef.trim() && sameTarget(f.target, target));
}

function create(s: MatterSnapshot, c: Change, request: Fact): Obligation | undefined {
  if (request.kind !== "chat") return;
  const { source, accountKey, chatKey } = request;
  const recipientKey = request.direction === "incoming" && request.origin === "other" ? request.actorKey
    : request.direction === "outgoing" && request.origin === "owner" ? request.recipientKey : null;
  if (!recipientKey?.trim()) return;
  const beneficiary = { source, accountKey, chatKey, recipientKey };
  const id = JSON.stringify([s.matterId, reference(c.request), recipientKey, c.purpose]);
  return {
    id, request: c.request, beneficiary, deliverableKey: c.purpose, deliverable: c.purpose,
    responsibleKey: accountKey, dueAt: null, progress: "pending", evidence: [],
  };
}

export function groupChanges(s: MatterSnapshot, j: Judgment, m: Materials) {
  const groups = new Map<string, Group>();
  const invalid = (reason: string) => ({ status: "invalid" as const, reason });
  for (const obligation of s.obligations) {
    if (groups.has(obligation.id)) return invalid("责任编号重复");
    groups.set(obligation.id, { obligation, changes: [] });
  }
  for (const c of j.changes) {
    if (!c.purpose.trim()) return invalid("没有说明要交付什么");
    const request = m.get(c.request);
    let group: Group | undefined;
    if (c.obligationId !== undefined) {
      group = groups.get(c.obligationId);
    } else {
      group = [...groups.values()].find(({ obligation: o }) =>
        reference(o.request) === reference(c.request) && o.deliverableKey === c.purpose);
    }
    if (!request) {
      m.hold(c.request, "请核实原请求");
      continue;
    }
    if (!group) {
      const obligation = create(s, c, request);
      if (!obligation) {
        m.hold(c.request, "请核实要把结果告诉谁");
        continue;
      }
      group = { obligation, changes: [] };
      groups.set(obligation.id, group);
    }
    group.changes.push(c);
  }
  return { status: "ok" as const, groups: [...groups.values()] };
}

function outstanding(o: Obligation, m: Materials, recheckNotice: boolean) {
  const who = o.beneficiary.recipientKey;
  const item = `${who} 等的「${o.deliverable}」`;
  if (o.progress === "pending" || o.progress === "responded") {
    m.missing.add(`${item}还缺本版交付证据，请核实执行结果`);
  } else if (o.progress === "delivered") {
    const latest = m.current.filter(f => (f.kind === "draft" || f.kind === "receipt") && sameTarget(f.target, o.beneficiary))
      .sort((a, b) => b.occurredAt - a.occurredAt)[0];
    let action = "请把结果告诉当事人";
    if (latest?.kind === "draft") action = latest.state === "prepared" ? "请确认草稿后再发送" : "请重新拟好草稿";
    if (recheckNotice) action = "请先复核原通知，避免重复发送";
    if (m.needsReconciliation(o)) action = "发送结果不明，请先对账";
    m.missing.add(`${item}已交付，尚未确认通知。${action}`);
  }
}

function reviewNotices(
  m: Materials, rev: number, obligation: Obligation, requestedAt: number, resultAt: number,
  previousNotices: Map<string, Evidence>, proposed: Evidence[], evidence: Map<string, Evidence>,
) {
  const target = obligation.beneficiary;
  const candidates = new Map(previousNotices);
  for (const e of proposed) candidates.set(reference(e), e);
  // 仅沿已明确属于这项责任的回执追踪修订，不按相同收件人接管其他发送。
  for (const e of [...candidates.values()]) {
    if (e.kind !== "receipt") continue;
    for (const { evidence: revision } of m.receiptRevisions(e)) candidates.set(reference(revision), revision);
  }
  // 用途在撤回后仍可回放；是否已通知只认本轮能重核的原件。
  const notifications = new Set<string>();
  const pending = new Map<string, Evidence>();
  const verified = new Set<string>();
  let notified = false;
  for (const e of candidates.values()) {
    const f = m.notification(e);
    const event = m.event(e);
    if (!event) continue;
    // 只记住 notify 明确指向的修订。原件补齐后仍须通过身份、版本、时序和 sent 核验。
    if (e.kind === "receipt") {
      if (m.blockedReceipt(e) || previousNotices.has(reference(e))) pending.set(key(e), e);
    } else if (previousNotices.has(reference(e))) {
      notifications.add(noticeBasis(rev, event.seq, e));
    }
    if (!f || f.occurredAt < requestedAt) continue;
    if (f.kind === "receipt" && f.rev === rev && !sameTarget(f.target, target)) {
      m.reconcile(target);
      m.hold(e, "发送回执与当事人不符，请先对账");
      continue;
    }
    if (f.kind === "receipt" && f.rev === rev && f.state === "unknown") {
      evidence.set(reference(e), e);
      pending.set(key(e), e);
      continue;
    }
    if (!isNotice(f, target, rev)) continue;
    if (f.kind === "receipt" && f.bindings && !f.bindings.some(b => belongs(b, obligation, rev, m.current))) {
      m.hold(e, "发送回执没有覆盖本项交付");
      continue;
    }
    if (f.kind === "receipt") {
      for (const revision of m.receiptRevisions(e)) {
        const original = m.get(revision.evidence);
        if (original?.kind === "receipt" && original.state === "unknown") m.unread.delete(revision.seq);
      }
    }
    // 已核过的过早通知也不再是未读。它不抵销责任，仍须有另一条有效通知。
    if (Number.isFinite(resultAt)) m.unread.delete(event.seq);
    else m.hold(e, "已有通知记录，请等验收后核对通知和交付的发生时间");
    if (f.occurredAt < resultAt) continue;
    if (f.kind === "receipt") verified.add(key(e));
    evidence.set(reference(e), e);
    notifications.add(noticeBasis(rev, event.seq, e));
    notified = true;
  }
  for (const e of pending.values()) {
    if (m.receiptRevisions(e).some(r => verified.has(key(r.evidence)))) continue;
    const event = m.event(e);
    if (event) notifications.add(pendingReceiptBasis(rev, event.seq));
    m.reconcile(target);
  }
  return { notified, notifications };
}

// 按证据阶段归并，不依赖模型列出变更的顺序。旧结论必须能追到本版验收。
export function update({ obligation: old, changes }: Group, s: MatterSnapshot, j: Judgment, m: Materials): Obligation {
  const target = old.beneficiary;
  const request = m.get(old.request);
  if (!request || request.chatKey !== target.chatKey || !(addressed(request, target) || outgoing(request, target))) {
    m.hold(old.request, "请核实原请求和当事人");
    return old;
  }
  const requestedAt = request.occurredAt;
  const evidence = new Map(old.evidence.map(e => [reference(e), e]));
  // 异常组的每个修订都要能回查身份。关联引用本身不代表通知用途。
  const refs = [...old.evidence, ...changes.flatMap(c => c.evidence)];
  for (const { evidence: e } of m.blockedRevisions(refs)) {
    evidence.set(reference(e), e);
  }
  function proposed(...kinds: Change["proposal"][]) {
    return changes.filter(c => kinds.includes(c.proposal)).flatMap(c => c.evidence);
  }
  function accept(refs: readonly Evidence[], check: (f: Fact) => boolean) {
    const accepted: Fact[] = [];
    for (const e of refs) {
      const f = m.get(e);
      if (!f || f.occurredAt < requestedAt || !check(f)) continue;
      evidence.set(reference(e), e);
      accepted.push(f);
    }
    return accepted;
  }
  const bases = new Set(old.progress === "waived" ? [] : old.conclusion?.split("\n"));
  const previousNotices = new Map<string, Evidence>();
  let missingReceipt = false;
  for (const e of old.evidence) {
    const event = m.event(e);
    if (!event) {
      if (e.kind === "receipt") missingReceipt = true;
      continue;
    }
    if (bases.has(noticeBasis(s.rev, event.seq, e))
      || (e.kind === "receipt" && bases.has(pendingReceiptBasis(s.rev, event.seq)))) {
      previousNotices.set(reference(e), e);
    }
  }
  const responses = accept([...old.evidence.filter(e => !previousNotices.has(reference(e))), ...proposed("promise", "respond")],
    f => outgoing(f, target));
  const verified = (f: Fact) => f.kind === "delivery" && f.rev === s.rev && confirmed(f) && matchesTarget(f, old.target);
  const prior = accept(old.evidence, verified);
  // 中断与补做都保留引用，只有本版且实际运行提交相符的终局才计入交付。
  const attempts = accept(proposed("deliver"), f => f.kind === "delivery" && f.rev === s.rev);
  const deliveries = attempts.filter(verified);
  const resultAt = Math.max(...[...prior, ...deliveries].map(f => f.occurredAt));
  const o: Obligation = { ...old, progress: responses.length ? "responded" : "pending" };
  delete o.conclusion;
  const { notified, notifications } = reviewNotices(m, s.rev, old, requestedAt, resultAt,
    previousNotices, proposed("notify"), evidence);
  if (missingReceipt) {
    // 缺页只续存本版缺席事件的待核标记，不把它当作本轮通知证据。
    // 事件恢复后仍须按原引用和序号匹配，再由 reviewNotices 核验当前回执。
    const visible = new Set(m.events.map(event => event.seq));
    for (const line of bases) {
      const seq = Number(/(\d+) 条事件$/.exec(line)?.[1]);
      if (Number.isSafeInteger(seq) && seq > 0 && seq <= s.lastSeq && !visible.has(seq)
        && line === pendingReceiptBasis(s.rev, seq)) notifications.add(line);
    }
  }
  if (notifications.size) o.conclusion = [...notifications].sort().join("\n");
  if (Number.isFinite(resultAt)) {
    o.progress = "delivered";
    const previousWaiver = prior.length && old.progress === "waived" && old.conclusion ? old.evidence : [];
    const knows = (f: Fact) => f.occurredAt >= resultAt && addressed(f, target) && key(f) !== key(old.request);
    if (notified) {
      o.progress = "notified";
      // 只在同一责任另有有效通知时核销已明确撤回的旧通知。缺原件仍待核实。
      for (const e of previousNotices.values()) m.reviewWithdrawal(e, target);
    } else if (accept(previousWaiver, knows).length) {
      o.progress = "waived";
      o.conclusion = old.conclusion;
    } else if (j.reason.trim() && accept(proposed("waive"), knows).length) {
      o.progress = "waived";
      o.conclusion = j.reason;
    }
  }
  for (const f of attempts) {
    if (f.kind === "delivery" && f.state === "succeeded" && (!confirmed(f) || !matchesTarget(f, old.target))) {
      m.hold(f, "请核对环境实际运行的版本和交付提交");
    }
  }
  for (const change of changes) {
    if (change.proposal === "defer") m.hold(change.request, "已暂缓，请复查还欠的结果");
    const unverified = (change.proposal === "deliver" && !Number.isFinite(resultAt))
      || (change.proposal === "respond" && o.progress === "pending")
      || ((change.proposal === "notify" || change.proposal === "waive") && o.progress === "delivered");
    if (unverified) {
      for (const e of change.evidence.length ? change.evidence : [change.request]) {
        const f = m.get(e);
        if (f && (!("rev" in f) || f.rev === s.rev)) m.hold(e, `请复查「${o.deliverable}」的依据`);
      }
    }
  }
  o.evidence = [...evidence.values()];
  outstanding(o, m, previousNotices.size > 0 || old.progress === "notified");
  return o;
}
