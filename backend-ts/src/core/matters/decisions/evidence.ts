import { isDeepStrictEqual } from "node:util";
import { MATTER_VERSION, type Address, type Evidence, type Fact, type Judgment, type MatterSnapshot, type Obligation } from "../contracts.ts";

export function key(e: Evidence) {
  return JSON.stringify([e.source, e.accountKey, e.kind, e.nativeId, e.revision]);
}

export function reference(e: Evidence) {
  return JSON.stringify([key(e), e.segmentId]);
}

export function sameTarget(a: Address, b: Address) {
  return a.source === b.source && a.accountKey === b.accountKey
    && a.chatKey === b.chatKey && a.recipientKey === b.recipientKey;
}

export function confirmed(f: Fact) {
  if (f.kind !== "delivery" || f.state !== "succeeded" || !f.environment.trim() || !f.attemptRef.trim()) return false;
  if (f.mode) return f.origin === "program" && f.servedVersion === null && !!f.resultVersion?.trim() &&
    (f.mode === "result" || f.mode === "local" || !!f.commit.trim());
  return !!f.commit.trim() && f.servedVersion === f.commit;
}

type Event = MatterSnapshot["events"][number];
type Effect = Extract<Fact, { kind: "delivery" | "receipt" }>;
type Receipt = Extract<Fact, { kind: "receipt" }>;
function objectKey(e: Evidence) {
  return JSON.stringify([e.source, e.accountKey, e.kind, e.nativeId]);
}

function receiptIdentity(f: Receipt) {
  return JSON.stringify([effectKey(f), f.actorKey, f.origin, f.chatKey, f.ref]);
}

function effectKey(f: Effect) {
  const scope = [f.source, f.accountKey, f.kind, f.rev];
  if (f.kind === "delivery") return JSON.stringify([...scope, f.attemptRef]);
  const { source, accountKey, chatKey, recipientKey } = f.target;
  return JSON.stringify([...scope, f.actionRef, source, accountKey, chatKey, recipientKey]);
}

// 只接受事项事件中的引用。原件暂时读不到和凭空造出的引用分开处理。
export function materials(s: MatterSnapshot, facts: readonly Fact[], j: Judgment) {
  const events = [...s.events].sort((a, b) => a.seq - b.seq);
  const byKey = new Map<string, Event>();
  const originals = new Map<string, Fact>();
  const invalid = (reason: string) => ({ status: "invalid" as const, reason });
  if (s.v !== MATTER_VERSION || !s.matterId.trim() || !Number.isSafeInteger(s.rev) || s.rev < 1
    || !Number.isSafeInteger(s.decidedSeq) || !Number.isSafeInteger(s.lastSeq)
    || s.decidedSeq < 0 || s.decidedSeq > s.lastSeq) return invalid("事项版本或进度不正确");
  let previous = 0;
  for (const event of events) {
    const id = key(event.evidence);
    if (!Number.isSafeInteger(event.seq) || event.seq <= previous || event.seq > s.lastSeq || byKey.has(id)) {
      return invalid("事项事件重复或序号不正确");
    }
    byKey.set(id, event);
    previous = event.seq;
  }
  for (const f of facts) {
    const id = key(f);
    if (!byKey.has(id)) continue;
    if (f.v !== MATTER_VERSION || !f.source.trim() || !f.accountKey.trim() || !f.nativeId.trim() || !f.revision.trim()
      || ("rev" in f && (!Number.isSafeInteger(f.rev) || f.rev < 1 || f.rev > s.rev))) return invalid("事件来源或版本不正确");
    const prior = originals.get(id);
    if (prior && !isDeepStrictEqual({ ...prior, receivedAt: f.receivedAt }, f)) return invalid("同一事件的原件冲突");
    originals.set(id, f);
  }

  const cited = [...j.evidence, ...j.changes.flatMap(c => [c.request, ...c.evidence])];
  for (const c of j.changes) {
    if (c.obligationId === undefined) continue;
    const old = s.obligations.find(o => o.id === c.obligationId);
    if (!old || reference(old.request) !== reference(c.request)) return invalid("责任编号和原请求不符");
  }
  const seen = new Set(cited.map(key));
  const retained = new Set([
    ...s.intents.map(i => key(i.basis)),
    ...s.obligations.flatMap(o => [key(o.request), ...o.evidence.map(key)]),
  ]);
  const missing = new Set<string>();
  const pending = new Set<number>();
  const unread = new Set<number>();
  const unavailable = new Map<string, Event>();
  const active = new Map<string, Fact>();
  const chats = new Map<string, Event[]>();
  const receipts = new Map<string, { current: Event[]; previous: Event[] }>();
  const blockedReceipts = new Set(s.obligations.flatMap(o => o.evidence)
    .filter(e => e.kind === "receipt" && !byKey.has(key(e))).map(objectKey));
  if (blockedReceipts.size) missing.add("缺少已关联的回执记录，请先对账");
  const linkedReceipts = new Set<string>();
  const reconcile: Address[] = [];
  let unknownTarget = false;
  function hold(e: Evidence, reason: string) {
    const event = byKey.get(key(e));
    if (event?.status === "pending") pending.add(event.seq);
    missing.add(reason);
  }
  for (const e of cited) {
    const event = byKey.get(key(e));
    if (!event || (event.evidence.segmentId !== undefined && event.evidence.segmentId !== e.segmentId)) {
      return invalid("引用不属于本事项");
    }
    const f = originals.get(key(e));
    if (e.segmentId !== undefined && f && !f.unavailable
      && (f.kind !== "chat" || !f.segments?.some(segment => segment.id === e.segmentId))) return invalid("引用的分句不存在");
  }

  // 没看到的事件不能被一次结单建议带过。保留提交用的原始 decidedSeq。
  let through = s.decidedSeq;
  for (const event of events) {
    const { seq, status, evidence } = event;
    if (seq > through + 1) missing.add(`请补查第 ${through + 1} 条起缺少的事件`);
    through = Math.max(through, seq);
    const id = key(evidence);
    const f = originals.get(id);
    if (evidence.kind === "receipt") {
      const object = objectKey(evidence);
      const revisions = receipts.get(object) ?? { current: [], previous: [] };
      // 首轮可能只引用新版。旧修订始终参与同一原件的身份比对，不参与终局判断。
      if (status === "superseded") revisions.previous.push(event);
      else revisions.current.push(event);
      receipts.set(object, revisions);
    }
    if (status === "superseded") continue;
    if (evidence.kind === "chat") {
      const object = objectKey(evidence);
      const revisions = chats.get(object) ?? [];
      revisions.push(event);
      chats.set(object, revisions);
    }
    if (status === "pending" && !seen.has(id)) unread.add(seq);
    if (!f || f.unavailable) {
      if (seen.has(id)) unavailable.set(id, event);
      continue;
    }
    if (status === "processed" || seen.has(id) || retained.has(id)) active.set(id, f);
  }
  if (through < s.lastSeq) missing.add(`请补查第 ${through + 1} 条起缺少的事件`);

  // 回执的修订号不表示先后。先核对同一原件的身份，再按发送动作判断终局。
  for (const [object, { current, previous }] of receipts) {
    const revisions = [...current, ...previous];
    if (!blockedReceipts.has(object)
      && !revisions.some(({ evidence: e }) => seen.has(key(e)) || retained.has(key(e)) || active.has(key(e)))) continue;
    const group = revisions.map(({ evidence }) => originals.get(key(evidence)))
      .filter((f): f is Receipt => f?.kind === "receipt" && !f.unavailable);
    if (!current.length || blockedReceipts.has(object) || group.length !== revisions.length
      || group.some(f => !f.actionRef.trim() || !f.actorKey.trim() || !f.ref.trim())
      || new Set(group.map(receiptIdentity)).size !== 1) {
      blockedReceipts.add(object);
      if (!group.length) unknownTarget = true;
      for (const f of group) reconcile.push(f.target);
      for (const { evidence } of revisions) {
        hold(evidence, "发送回执的身份无法核实，请先对账");
        active.delete(key(evidence));
      }
      continue;
    }
    const live = group.filter(f => byKey.get(key(f))?.status !== "superseded");
    for (const f of live) active.set(key(f), f);
    if (live.some(f => f.state === "sent")) {
      for (const { evidence } of previous) linkedReceipts.add(key(evidence));
    }
  }

  // 同一次动作的终局优先于迟到的进度。其他动作成功不代表这一笔已对账。
  const effects = new Map<string, Effect[]>();
  for (const f of active.values()) {
    if (f.kind !== "receipt" && f.kind !== "delivery") continue;
    const id = effectKey(f);
    const group = effects.get(id) ?? [];
    group.push(f);
    effects.set(id, group);
  }
  for (const group of effects.values()) {
    const terminal = group.filter(f => f.state !== "unknown" && f.state !== "pending");
    const outcomes = new Set(terminal.map(f => f.kind === "receipt" ? f.state
      : JSON.stringify([f.state, f.commit, f.environment, f.servedVersion])));
    if (outcomes.size > 1) {
      for (const f of group) {
        hold(f, "同一次执行的结果冲突，请先对账");
        if (f.kind === "receipt") {
          blockedReceipts.add(objectKey(f));
          reconcile.push(f.target);
        }
        active.delete(key(f));
      }
    } else if (!terminal.length) {
      for (const f of group) {
        if (f.kind === "receipt") reconcile.push(f.target);
        if (f.state === "unknown") hold(f, `请先对账，核实${f.kind === "receipt" ? "发送" : "交付"}结果`);
        else if (f.rev === s.rev) hold(f, "请等待执行结束再核实交付");
      }
    }
  }

  return {
    status: "ok" as const, missing, pending, unread, hold, events,
    reviewWithdrawal(e: Evidence, target: Address) {
      const id = key(e);
      const f = originals.get(id);
      const original = byKey.get(id);
      if (!original || f?.kind !== "chat" || f.unavailable === "missing" || f.direction !== "outgoing"
        || f.source !== target.source || f.accountKey !== target.accountKey || f.recipientKey !== target.recipientKey) return;
      // 删除和失权通常另投新修订。即使原事件已被替代，也要核对原件和撤回的身份。
      for (const event of chats.get(objectKey(e)) ?? []) {
        const revision = key(event.evidence);
        const change = originals.get(revision);
        if (change?.kind !== "chat" || (change.unavailable !== "deleted" && change.unavailable !== "revoked")
          || change.actorKey !== f.actorKey || change.origin !== f.origin || change.chatKey !== f.chatKey
          || change.direction !== f.direction || change.recipientKey !== f.recipientKey) continue;
        unavailable.delete(id);
        unavailable.delete(revision);
        unread.delete(original.seq);
        unread.delete(event.seq);
      }
    },
    pendingSeqs() {
      for (const { evidence, seq } of unavailable.values()) hold(evidence, `请重新核实第 ${seq} 条事件的原件`);
      return [...new Set([...pending, ...unread])].sort((a, b) => a - b);
    },
    event: (e: Evidence) => byKey.get(key(e)),
    receiptRevisions: (e: Evidence) => active.has(key(e)) || linkedReceipts.has(key(e))
      ? receipts.get(objectKey(e))?.current ?? [] : [],
    blockedRevisions(refs: readonly Evidence[]) {
      const objects = new Set(refs.filter(e => e.kind === "receipt").map(objectKey));
      return [...objects].flatMap(id => {
        const group = receipts.get(id);
        return group && blockedReceipts.has(id) ? [...group.previous, ...group.current] : [];
      });
    },
    blockedReceipt: (e: Evidence) => blockedReceipts.has(objectKey(e)),
    reconcile: (target: Address) => reconcile.push(target),
    needsReconciliation: (o: Obligation) => unknownTarget || reconcile.some(a => sameTarget(a, o.beneficiary))
      || o.evidence.some(e => blockedReceipts.has(objectKey(e))),
    // 新修订可能比旧正文先被读到，修订号不表示顺序。原件失效或版本有歧义时不采信。
    notification(e: Evidence) {
      const f = active.get(key(e));
      if (!f || (e.segmentId !== undefined && (f.kind !== "chat" || !f.segments?.some(s => s.id === e.segmentId)))) return;
      if (f.kind === "chat" && chats.get(objectKey(e))?.length !== 1) return;
      return f;
    },
    get: (e: Evidence) => active.get(key(e)),
    current: [...active.values()].filter(f => !("rev" in f) || f.rev === s.rev),
  };
}

export type Materials = Extract<ReturnType<typeof materials>, { status: "ok" }>;
