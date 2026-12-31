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

function outstanding(o: Obligation, m: Materials) {
  const who = o.beneficiary.recipientKey;
  const item = `${who} 等的「${o.deliverable}」`;
  if (o.progress === "pending" || o.progress === "responded") {
    m.missing.add(`${item}还缺本版交付证据，请核实执行结果`);
  } else if (o.progress === "delivered") {
    const latest = m.current.filter(f => (f.kind === "draft" || f.kind === "receipt") && sameTarget(f.target, o.beneficiary))
      .sort((a, b) => b.occurredAt - a.occurredAt)[0];
    let action = "请把结果告诉当事人";
    if (latest?.kind === "draft") action = latest.state === "prepared" ? "请确认草稿后再发送" : "请重新拟好草稿";
    if (latest?.kind === "receipt" && latest.state === "unknown") action = "发送结果不明，请先对账";
    m.missing.add(`${item}已交付，尚未确认通知。${action}`);
  }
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
  const responses = accept([...old.evidence, ...proposed("promise", "respond")], f => outgoing(f, target));
  const verified = (f: Fact) => f.kind === "delivery" && f.rev === s.rev && confirmed(f);
  const prior = accept(old.evidence, verified);
  // 中断与补做都保留引用，只有本版且实际运行提交相符的终局才计入交付。
  const attempts = accept(proposed("deliver"), f => f.kind === "delivery" && f.rev === s.rev);
  const deliveries = attempts.filter(verified);
  const resultAt = Math.max(...[...prior, ...deliveries].map(f => f.occurredAt));
  const o: Obligation = { ...old, progress: responses.length ? "responded" : "pending" };
  delete o.conclusion;
  if (Number.isFinite(resultAt)) {
    o.progress = "delivered";
    const previousNotice = prior.length && old.progress === "notified" ? old.evidence : [];
    const notices = accept([...previousNotice, ...proposed("notify")], f => f.occurredAt >= resultAt
      && (outgoing(f, target) || (f.kind === "receipt" && f.rev === s.rev && f.state === "sent"
        && !!f.actionRef.trim() && sameTarget(f.target, target))));
    const previousWaiver = prior.length && old.progress === "waived" && old.conclusion ? old.evidence : [];
    const knows = (f: Fact) => f.occurredAt >= resultAt && addressed(f, target) && key(f) !== key(old.request);
    if (notices.length) o.progress = "notified";
    else if (accept(previousWaiver, knows).length) {
      o.progress = "waived";
      o.conclusion = old.conclusion;
    } else if (j.reason.trim() && accept(proposed("waive"), knows).length) {
      o.progress = "waived";
      o.conclusion = j.reason;
    }
  }
  for (const f of attempts) {
    if (f.kind === "delivery" && f.state === "succeeded" && !confirmed(f)) {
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
  outstanding(o, m);
  return o;
}
