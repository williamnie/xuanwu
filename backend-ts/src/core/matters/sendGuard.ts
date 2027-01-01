import { mayClarify } from "./draftScope.ts";
import { sourceRisk } from "./sources.ts";
import { reference } from "./decisions/evidence.ts";
import { releaseEnvironment } from "../packages/delivery/deploymentRead.ts";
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
  if (!job || !delivery) return false;
  if (delivery.mode === "result") {
    const result = db.get("select * from jobs where id=? and state='done'",job);
    return !!result && delivery.resultVersion === subjectVersion([result.id,result.kind,result.result,result.ended_at]);
  }
  if (!deliveryId) return false;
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
  const verdict = JSON.parse(current.outcome_json), candidate = JSON.parse(current.snapshot_json);
  const valid = delivery.mode ? request.limit === delivery.mode && delivery.resultVersion === subjectVersion([delivery.revision, candidate])
    : (request.dispatch === "deploy" || request.limit === "deploy") && verdict?.live === true &&
      (verdict.releaseEnvironment ?? releaseEnvironment(request.original)) === delivery.environment;
  return (!hold || hold.status === "released") && valid &&
    request.target.nodeId === delivery.accountKey && request.target.cwd === (delivery.cwd ?? delivery.project) &&
    JSON.parse(current.receipt_json)?.ok === true && (candidate.head ?? "") === delivery.commit && delivery.ref === "delivery:" + deliveryId;
}

function matches(d: GateDeps, row: Pending, saved: RecordOfSend, marker: string) {
  const plan = JSON.parse(saved.plan) as Plan;
  if (!plan.parts || plan.parts.length !== plan.bindings.length || !plan.parts.length ||
      new Set(plan.bindings.map(b => b.obligationId)).size !== plan.parts.length) return false;
  return plan.parts.every((part, i) => matchesPart(d,row,saved,marker,{ ...plan, ...part, bindings: [plan.bindings[i]] }));
}

function matchesPart(d: GateDeps, row: Pending, saved: RecordOfSend, marker: string, plan: Plan) {
  const { job, deliveryId, address, bindings, delivery, basis } = plan;
  const db = d.store, now = d.clock.now();
  if (saved.state !== "awaiting" || marker !== saved.ref || plan.ref !== marker || row.kind !== "once" ||
      !row.latest_at || row.latest_at <= now || saved.fingerprint !== subjectVersion([row.id, row.action, row.args, row.print, row.created_at])) return false;

  const snapshot = loadMatter(db, plan.id);
  const { v, matterId, rev, lastSeq, decidedSeq } = snapshot;
  if (matterId !== "matter:v1:" + saved.mid || snapshot.state !== "open" || rev !== saved.rev || basis.rev !== rev ||
      basis.matterId !== matterId || basis.v !== v || basis.lastSeq !== saved.seq || basis.decidedSeq !== saved.seq ||
      lastSeq < saved.seq || decidedSeq !== lastSeq || snapshot.events.some(e => e.status === "pending") ||
      row.state !== "card" && JSON.parse(row.cause).approved !== true) return false;
  const mid = matterKey(matterId);
  const linked = (type: string, entity: string) => db.get(`select 1 from matter_links where matter_id=? and entity_type=?
    and entity_id=? and role='owner' and from_rev=? and to_rev is null`, mid, type, entity, rev);
  if (!linked("grant", String(row.id)) || job && !linked("job", String(job))) return false;
  const binding = bindings[0];
  const ob = snapshot.obligations.find(o => o.id === binding?.obligationId);
  if (!ob || bindings.length !== 1 || !sameTarget(ob.beneficiary, address) || binding.rev !== rev ||
    reference(binding.request) !== reference(ob.request) || plan.fingerprint !== subjectVersion(ob)) return false;
  if (binding.purpose === "notify") {
    if (!delivery || ob.progress !== "delivered" || !belongs(binding, ob, rev, [delivery]) || !sameDelivery(d, plan)) return false;
    if (delivery.mode !== "result" && (!deliveryId || !linked("delivery",deliveryId) || !linked("attempt",delivery.attemptRef))) return false;
  } else if (binding.purpose === "clarify") {
    const args = JSON.parse(row.args);
    if (delivery || job || !mayClarify(String(d.actions.get(row.action)?.words?.(args) ?? args.text ?? ""), ob, snapshot.obligations, (JSON.parse(saved.plan) as Plan).bindings.length)) return false;
  } else if (!["answer","respond"].includes(binding.purpose) || ob.target || delivery || job || !["pending","responded"].includes(ob.progress)) return false;
  const previous = basis.watermarks.find(w => w.source === address.source && w.accountKey === address.accountKey && w.chatKey === address.chatKey);
  if (!previous || sourceRisk(db,plan.id,ob,delivery?.occurredAt ?? 0)) return false;
  if (db.get(`select 1 from source_events where source=? and account_key=? and chat_key=? and id>? and kind='chat'
    and origin='other' and actor_key=?`,
    address.source,address.accountKey,address.chatKey,Number(previous.version),address.recipientKey)) return false;
  if (db.get(`select 1 from matter_outbox o left join matter_sends s on s.ref=o.ref where o.matter_id=? and o.ref<>?
      and o.state in ('unknown','running','awaiting') and (s.plan is null or exists (select 1 from json_each(s.plan,'$.bindings') b
      where json_extract(b.value,'$.obligationId')=?))`,mid,marker,ob.id)) return false;
  const req = ob.request;
  const origins = db.all<Mail>(`select i.* from inbox i join source_inbox b on b.inbox_id=i.id
    join source_events s on s.id=b.source_id join matter_links l on l.entity_id=cast(i.id as text)
    where l.matter_id=? and l.entity_type='inbox' and l.role='owner' and l.to_rev is null and i.who='other'
      and s.origin='other' and s.direction='incoming' and s.kind='chat' and s.source=? and s.account_key=?
      and s.chat_key=? and s.actor_key=? and s.native_id=? and s.revision=? and i.id=?`,
    mid, address.source, address.accountKey, address.chatKey, address.recipientKey, req.nativeId, req.revision, plan.origin);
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
  if (row.action === "job_code" && d.store.get("select 1 from matter_holds where grant_id=?", row.id)) return false;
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
