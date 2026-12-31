import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Store } from "../db.ts";
import { normalizeChat } from "../perception/chat/normalizeChat.ts";
import { planReply } from "../communication/replies/planReply.ts";
import { reduceMatter } from "./decisions/index.ts";
import { key } from "./decisions/evidence.ts";
import { matterKey, recordFacts, readSourceOffset } from "./store.ts";
import { MATTER_VERSION, type Conversation, type Decision, type Evidence, type Expected, type Fact,
  type Judgment, type MatterSnapshot, type Obligation, type Proposed, type SourceBatch, type CommitResult } from "./contracts.ts";

type Prepared = { expected: Expected; proposed: Proposed; round?: number };
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
// 计划只在本进程内有效，重启后重读事实。数据库保留决定及待办引用，不保存原会话全文。
const prepared = new WeakMap<Prepared, string>();

export function receiveChat(db: Store, batch: SourceBatch, matter?: { id: string; goal: string }, inboxIds?: number[]) {
  return db.tx(() => {
    const previous = readSourceOffset(db, batch);
    const normalized = normalizeChat(batch, previous);
    if (normalized.status !== "ok") throw new Error(normalized.reason);
    return recordFacts(db, normalized.facts, { matter, inboxIds, offset: { previous, next: normalized.next } });
  });
}

function ref(row: Record<string, any>): Evidence {
  return { source: row.source, kind: row.kind, accountKey: row.account_key,
    nativeId: row.native_id, revision: row.revision, ...(row.segment_id != null ? { segmentId: row.segment_id } : {}) };
}

export function loadMatter(db: Store, id: string): MatterSnapshot {
  const mid = matterKey(id);
  const m = db.get("select * from matters where id=?", mid);
  if (!m) throw Error("找不到要跟进的事项");
  const rows = db.all(`select s.*,e.seq,e.segment_id,e.status from matter_events e join source_events s on s.id=e.source_id
    where e.matter_id=? order by e.seq`, mid);
  const events = rows.map(row => ({ seq: row.seq, evidence: ref(row), status: row.status }));
  const intents = db.all(`select s.*,i.segment_id,i.rev,i.operation,i.proposer_key,i.before_scope,i.after_scope
    from matter_intents i join source_events s on s.id=i.source_id where i.matter_id=? order by i.id`, mid)
    .map(r => ({ rev: r.rev, operation: r.operation, proposerKey: r.proposer_key, basis: ref(r), before: r.before_scope, after: r.after_scope }));
  const watermarks = db.all(`select s.source,s.account_key,s.chat_key,max(f.id) watermark from matter_events e
    join source_events s on s.id=e.source_id join source_events f on s.source=f.source and s.account_key=f.account_key
    and s.chat_key=f.chat_key where e.matter_id=? and s.kind='chat' group by 1,2,3 order by 1,2,3`, mid)
    .map(r => ({ source: r.source, accountKey: r.account_key, chatKey: r.chat_key, version: String(r.watermark) }));
  const obligations = db.all(`select s.source,s.account_key,s.kind,s.native_id,s.revision,o.*,t.target_json from matter_obligations o
    join source_events s on o.request_id=s.id left join matter_delivery_targets t on t.matter_id=o.matter_id and t.obligation_id=o.id
    where o.matter_id=? order by o.id`, mid).map((r): Obligation => ({
      id: r.id, request: ref(r), beneficiary: JSON.parse(r.beneficiary_key), deliverableKey: r.deliverable_key,
      deliverable: r.deliverable, responsibleKey: r.responsible_key, dueAt: r.due_at, progress: r.progress,
      evidence: JSON.parse(r.evidence_refs), ...(r.due_words ? { dueWords: r.due_words } : {}),
      ...(r.conclusion ? { conclusion: r.conclusion } : {}), ...(r.target_json ? { target: JSON.parse(r.target_json) } : {}),
    }));
  return { v: MATTER_VERSION, matterId: "matter:v1:" + mid.toString("hex"), rev: m.rev, lastSeq: m.last_seq,
    decidedSeq: m.decided_seq, state: m.state, goal: m.goal, events, intents, watermarks, obligations };
}

export function saveObligations(db: Store, id: string, obligations: readonly Obligation[]) {
  const mid = matterKey(id);
  const requests = new Map(db.all(`select s.* from source_events s join matter_events e on e.source_id=s.id
    where e.matter_id=? and s.kind='chat'`, mid).map(r => [key(ref(r)), r.id]));
  for (const o of obligations) {
    const request = requests.get(key(o.request));
    if (!request) throw Error("没有可核对的原请求");
    const { source, accountKey, chatKey, recipientKey } = o.beneficiary;
    const address = JSON.stringify({ source, accountKey, chatKey, recipientKey });
    const updated = db.run(`insert into matter_obligations(matter_id,id,request_id,segment_id,beneficiary_key,deliverable_key,
      deliverable,due_at,due_words,responsible_key,progress,conclusion,evidence_refs) values(?,?,?,?,?,?,?,?,?,?,?,?,?)
      on conflict(matter_id,id) do update set progress=excluded.progress,conclusion=excluded.conclusion,
      evidence_refs=excluded.evidence_refs,due_at=excluded.due_at,due_words=excluded.due_words
      where request_id=excluded.request_id and segment_id is excluded.segment_id and beneficiary_key=excluded.beneficiary_key
      and deliverable_key=excluded.deliverable_key`, mid, o.id, request, o.request.segmentId ?? null, address, o.deliverableKey,
      o.deliverable, o.dueAt, o.dueWords ?? null, o.responsibleKey, o.progress, o.conclusion ?? null, JSON.stringify(o.evidence));
    if (!updated) throw Error("责任归属已变化");
    if (o.target) db.run("insert into matter_delivery_targets values(?,?,?) on conflict do nothing", mid, o.id, JSON.stringify(o.target));
  }
}

// 调用者从已核实的来源回读材料，主脑只提供 judgment 和草稿，不能提供动作权限。
export function propose(db: Store, s: MatterSnapshot, facts: readonly Fact[], judgment: Judgment,
  conversation?: Conversation, text?: string): Prepared {
  if (!isDeepStrictEqual(loadMatter(db, s.matterId), s)) throw Error("事项已变化，需要重读");
  const result = reduceMatter(s, facts, judgment);
  if (result.status === "invalid") throw Error(result.reason);
  const decision = result.decision;
  const expected: Expected = { ...decision.basis, seenSeqs: s.events.filter(e => e.status === "pending"
    && facts.some(f => key(f) === key(e.evidence))).map(e => e.seq) };
  const proposed: Proposed = { decision, actions: [] };
  if (conversation) {
    // C 的 basis 是比较交换前的版本。A 只看本次已经覆盖的连续前缀。
    const basis = { ...decision.basis, decidedSeq: through(s, decision) };
    const draft = text ? { text, target: conversation.original, basis, bindings: conversation.draft?.bindings } : conversation.draft;
    proposed.reply = planReply(s, { ...decision, basis }, { ...conversation, facts, draft });
  }
  const plan = { expected, proposed };
  prepared.set(plan, digest(plan));
  return plan;
}

/** 原件均已核清时，只决定是否拟稿，不重新解释其他责任的历史结论。 */
export function proposeReply(db: Store, s: MatterSnapshot, conversations: Conversation[], judgment: Judgment, round: number): Prepared {
  const { v, matterId, rev, lastSeq, decidedSeq, watermarks } = s;
  if (decidedSeq !== lastSeq || !isDeepStrictEqual(loadMatter(db, matterId), s)) throw Error("事项有未核实的变化");
  const basis = { v, matterId, rev, lastSeq, decidedSeq, watermarks };
  const decision: Decision = { basis, judgment, obligations: s.obligations, pendingSeqs: [], missing: [], canClose: false };
  const replies = conversations.map(conversation => planReply(s, decision, conversation));
  const blocked = replies.find(reply => reply.status !== "draft");
  const first = replies[0];
  const reply = blocked ?? (first.status === "draft" ? { ...first,
    bindings: replies.flatMap(r => r.status === "draft" ? [...r.bindings ?? []] : []) } : first);
  const plan: Prepared = { round, expected: { ...basis, seenSeqs: [] }, proposed: { decision, reply, actions: [] } };
  prepared.set(plan, digest(plan));
  return plan;
}

function through(s: MatterSnapshot, d: Decision) {
  const pending = new Set(d.pendingSeqs);
  let n = s.decidedSeq;
  for (const e of s.events) {
    if (e.seq <= n) continue;
    if (e.seq !== n + 1 || pending.has(e.seq)) break;
    n = e.seq;
  }
  return n;
}

export function commitDecision(db: Store, plan: Prepared): CommitResult {
  const { expected, proposed: { decision, reply, actions } } = plan;
  const decisionRef = digest(plan);
  if (prepared.get(plan) !== decisionRef || actions.length) return { status: "denied", reason: "决定未核实或夹带了外部动作" };
  return db.sqlite.transaction((): CommitResult => {
    const existing = db.get("select action_refs from matter_decisions where ref=?", decisionRef);
    if (existing) return { status: "duplicate", decisionRef, actionRefs: JSON.parse(existing.action_refs) };
    const { seenSeqs, ...basis } = expected;
    const { events, intents, obligations, state, goal, ...current } = loadMatter(db, expected.matterId);
    if (state !== "open" || !isDeepStrictEqual(current, basis)) return { status: "stale", reason: "有新消息或指令，先重新核对" };
    const mid = matterKey(current.matterId);
    const pending = new Set(decision.pendingSeqs);
    const seen = new Set(seenSeqs);
    if (events.some(e => e.status === "pending" && !pending.has(e.seq) && !seen.has(e.seq))) {
      return { status: "denied", reason: "不能跳过没有看过的原件" };
    }
    for (const seq of seen) if (!pending.has(seq)) db.run(
      "update matter_events set status='processed' where matter_id=? and seq=? and status='pending'", mid, seq);
    const decided = through({ ...current, events, intents, obligations, state, goal }, decision);
    saveObligations(db, current.matterId, decision.obligations);
    const next = decision.judgment.next;
    const closed = decision.canClose && decided === current.lastSeq && next.kind === "close" && (!reply || reply.status === "skip")
      && !db.get("select 1 from matter_outbox where matter_id=? and state in ('running','unknown','awaiting')", mid);
    db.run("update matters set decided_seq=?,state=?,next_ref=?,next_at=? where id=?",
      decided, closed ? "closed" : "open", closed ? null : next.reason, closed ? null : next.checkAt ?? null, mid);
    db.run("update matter_outbox set state='stale' where matter_id=? and state='pending'", mid);
    const actionRefs: string[] = [];
    if (!closed && reply?.status === "draft" && decided === current.lastSeq) {
      const ref = digest(["draft", decisionRef]);
      // 不在流水复制草稿。重启回查原稿、核对水位后再交给 Gate，不能直接发。
      db.run("insert into matter_outbox(ref,matter_id,rev,seq,purpose,state) values(?,?,?,?,?,?)",
        ref, mid, current.rev, decided, "draft", "pending");
      actionRefs.push(ref);
    }
    db.run("insert into matter_decisions values(?,?,?,?,?,?,?)", decisionRef, mid, current.rev, current.lastSeq,
      next.kind, decision.judgment.reason, JSON.stringify(actionRefs));
    return { status: "applied", decisionRef, actionRefs };
  }).immediate();
}
