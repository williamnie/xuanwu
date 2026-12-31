import { isDeepStrictEqual } from "node:util";
import type { GateDeps } from "../gate.ts";
import { banOf, changedReply, printOf, type Pending } from "../gateRows.ts";
import type { Mail } from "../inbox.ts";
import { subjectVersion } from "../subjects.ts";
import { belongs } from "./binding.ts";
import { sameTarget } from "./decisions/evidence.ts";
import { loadMatter } from "./integration.ts";
import { matterKey } from "./store.ts";
import type { prepareDraft } from "./delivery.ts";

type Plan = NonNullable<ReturnType<typeof prepareDraft>>;
type RecordOfSend = { ref: string; plan: string; fingerprint: string; state: string; rev: number; seq: number; mid: string };

function sameDelivery(d: GateDeps, plan: Plan) {
  const { job, deliveryId, delivery } = plan;
  const db = d.store;
  const current = db.get(`select d.request_json,d.outcome_json,c.snapshot_json,a.receipt_json
    from deliveries d join delivery_attempts a on a.delivery_id=d.delivery_id and a.rev=d.rev and a.attempt_id=d.attempt_id
    join delivery_candidates c on c.delivery_id=d.delivery_id and c.rev=d.rev and c.attempt_id=a.attempt_id
      and c.candidate_id=d.candidate_id and c.candidate_id=a.candidate_id
    join jobs j on j.id=d.job_id and a.job_ref='J'||j.id and j.kind='code' and j.state='done'
    where d.kind='change' and d.phase='delivered' and d.delivery_id=? and d.job_id=? and a.node_id=?
      and d.attempt_id=? and d.candidate_id=? and a.stop_requested=0`,
    deliveryId, job, delivery.accountKey, delivery.attemptRef, delivery.revision);
  if (!current) return false;
  const request = JSON.parse(current.request_json);
  const hold = db.get("select status from journal where kind='mark' and text=? order by id desc limit 1", "business-hold:J" + job);
  return (!hold || hold.status === "released") && request.dispatch === "deploy" &&
    request.target.nodeId === delivery.accountKey && request.target.cwd === delivery.project &&
    JSON.parse(current.outcome_json)?.live === true && JSON.parse(current.receipt_json)?.ok === true &&
    JSON.parse(current.snapshot_json).head === delivery.commit && delivery.ref === "delivery:" + deliveryId;
}

function matches(d: GateDeps, row: Pending, saved: RecordOfSend, marker: string) {
  const plan = JSON.parse(saved.plan) as Plan;
  const { job, deliveryId, address, bindings, delivery, basis } = plan;
  const db = d.store, now = d.clock.now();
  if (saved.state !== "awaiting" || marker !== saved.ref || plan.ref !== marker || row.kind !== "once" ||
      !row.latest_at || row.latest_at <= now || saved.fingerprint !== subjectVersion([row.id, row.action, row.args, row.print, row.created_at])) return false;

  const snapshot = loadMatter(db, plan.id);
  const { v, matterId, rev, lastSeq, decidedSeq, watermarks } = snapshot;
  if (matterId !== "matter:v1:" + saved.mid || snapshot.state !== "open" || rev !== saved.rev ||
      lastSeq !== saved.seq || decidedSeq !== lastSeq || snapshot.events.some(e => e.status === "pending") ||
      !isDeepStrictEqual(basis, { v, matterId, rev, lastSeq, decidedSeq, watermarks })) return false;
  const mid = matterKey(matterId);
  const linked = (type: string, entity: string) => db.get(`select 1 from matter_links where matter_id=? and entity_type=?
    and entity_id=? and role='owner' and from_rev<=? and to_rev is null`, mid, type, entity, rev);
  if (!linked("job", String(job)) || !linked("grant", String(row.id)) || !linked("attempt", delivery.attemptRef) ||
      !linked("delivery", deliveryId) || !sameDelivery(d, plan)) return false;
  if (db.get(`select 1 from matter_events e join source_events s on s.id=e.source_id
      left join source_offsets p on p.source=s.source and p.account_key=s.account_key and p.object_key=s.chat_key
      where e.matter_id=? and e.status!='superseded' and (s.unavailable is not null or p.gap is not null)`, mid) ||
      db.get("select 1 from matter_outbox where matter_id=? and ref<>? and state in ('unknown','running','awaiting')", mid, marker)) return false;

  const ob = snapshot.obligations.length === 1 && snapshot.obligations[0];
  if (!ob || ob.progress !== "delivered" || bindings.length !== 1 || !sameTarget(ob.beneficiary, address) ||
      !belongs(bindings[0], ob, rev, [delivery])) return false;
  const req = ob.request;
  const origins = db.all<Mail>(`select i.* from inbox i join source_inbox b on b.inbox_id=i.id
    join source_events s on s.id=b.source_id join matter_links l on l.entity_id=cast(i.id as text)
    where l.matter_id=? and l.entity_type='inbox' and l.role='owner' and l.to_rev is null and i.who='other'
      and s.origin='other' and s.direction='incoming' and s.kind='chat' and s.source=? and s.account_key=?
      and s.chat_key=? and s.actor_key=? and s.native_id=? and s.revision=?`,
    mid, address.source, address.accountKey, address.chatKey, address.recipientKey, req.nativeId, req.revision);
  const action = d.actions.get(row.action), args = JSON.parse(row.args), spec = JSON.parse(row.spec);
  if (origins.length !== 1 || !action || action.level !== "send" || action.offered?.() === false ||
      action.moved && !Number.isFinite(spec.mark) || action.replyContext && spec.reply?.mail !== origins[0].id ||
      action.refuse?.(args) || banOf(db, action, args) || changedReply(db, action, row.spec) ||
      action.staleAfter && now - row.created_at > action.staleAfter) return false;
  const reply = action.replyTo?.(origins[0], action.words?.(args) ?? args.text);
  return !!reply && printOf(row.action, action.tidy?.(reply) ?? reply) === row.print;
}

/** 只约束已绑定的事项草稿。审批和真正发送之间可能有异步拉取，领取时仍要以主库最新记录为准。 */
export function allowDraft(d: GateDeps, row: Pending, changed = false): boolean {
  if (row.kind !== "once") return true;
  const db = d.store;
  const saved = db.get<RecordOfSend>(`select s.*,o.rev,o.seq,o.state,lower(hex(o.matter_id)) mid from matter_sends s
    left join matter_outbox o on o.ref=s.ref where s.grant_id=?`, row.id);
  const marker = JSON.parse(row.spec).matterRef;
  if (!saved && !marker) return true;
  try {
    if (!changed && saved && matches(d, row, saved, marker)) return true;
  } catch {
    // 原件、回执或插件状态不可核实。无法证明仍然有效时不执行，也不转换成可复用的同意。
  }
  const reason = "原任务、会话或批准有变化，这份草稿没有发出。请先核对当前版本、原收件人和既有回执。";
  db.tx(() => {
    if (!db.run("update grants set state='void',note=?,updated_at=? where id=? and state in ('card','counting','waiting')",
      reason, d.clock.now(), row.id)) return;
    const ref = saved?.ref ?? marker;
    db.run(`update matter_outbox set state='stale' where ref=? and state='awaiting' and exists
      (select 1 from matter_links l where l.matter_id=matter_outbox.matter_id and l.entity_type='grant' and l.entity_id=?)`,
      ref, String(row.id));
    db.run(`update matters set next_at=?,next_ref=? where state='open' and id in
      (select matter_id from matter_links where entity_type='grant' and entity_id=? and role='owner' and to_rev is null)`,
      d.clock.now(), reason, String(row.id));
    d.inbox.put({ who: "self", name: "核对待发稿", channel: "事项复查", key: "matter-recheck:A" + row.id,
      body: `核对 A${row.id} 的沟通责任。${reason}不能沿用旧批准，结果不明时只对账。` });
  });
  d.changed();
  return false;
}
