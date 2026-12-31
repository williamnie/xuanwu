import type { Core } from "../core.ts";
import type { Mail } from "../inbox.ts";
import type { Turn } from "../turn.ts";
import { Refused } from "../turn.ts";
import { subjectVersion } from "../subjects.ts";
import { requestOf, type ChangeRow, type EditReceipt } from "../packages/delivery/changeRow.ts";
import { environment } from "../packages/delivery/deploymentRead.ts";
import { businessHeld } from "../collaboration/commands.ts";
import { linkMatter, matterKey, recordFacts } from "./store.ts";
import { commitDecision, loadMatter, propose } from "./integration.ts";
import { originalFact } from "./chain.ts";
import { MATTER_VERSION, type Basis, type Address, type DeliveryFact, type Fact, type Judgment, type ReplyBinding } from "./contracts.ts";

type Request = { origin: Mail; job?: number; issue?: number };
type Plan = { job: number; deliveryId: string; basis: Basis; ref: string; id: string; delivery: DeliveryFact; bindings: readonly ReplyBinding[]; address: Address };
function scope(core: Core, item: Request) {
  const ids = core.store.all(`select distinct lower(hex(matter_id)) id from matter_links
    where role='owner' and entity_type='inbox' and entity_id=? and to_rev is null`, String(item.origin.id));
  return ids.length === 1 ? "matter:v1:" + ids[0].id : undefined;
}

function link(core: Core, id: string, type: string, entity: string, rev: number) {
  linkMatter(core.store, id, { type, entityId: entity, role: "owner", fromRev: rev });
}

/** 只采集当前交付与实际执行回执。读不到不会退回到从作者文字里猜会话。 */
export function traceDelivery(core: Core, item: Request) {
  if (!item.job || !core.changes) return;
  const db = core.store, id = scope(core, item);
  if (!id) return;
  const row = db.get<ChangeRow>("select * from deliveries where kind='change' and job_id=?", item.job);
  const saved = row && db.get(`select node_id,job_ref,receipt_json from delivery_attempts
    where attempt_id=? and delivery_id=? and rev=?`, row.attempt_id, row.delivery_id, row.rev);
  if (!row || !saved || saved.job_ref !== "J" + item.job) return;
  const req = requestOf(row);
  if (req.target.nodeId !== saved.node_id || req.issue && item.issue && req.issue.id !== item.issue) return;
  const bound = db.get(`select m.rev from matter_links l join matters m on m.id=l.matter_id where l.matter_id=?
    and l.entity_type='job' and l.entity_id=? and l.role='owner' and l.to_rev is null and l.from_rev=m.rev`, matterKey(id), String(item.job));
  if (!bound) return;
  const receipt = JSON.parse(saved.receipt_json ?? "null") as EditReceipt | null;
  const issue = item.issue ?? req.issue?.id;
  const bind = (type: string, value: string) => link(core, id, type, value, bound.rev);
  db.tx(() => {
    bind("attempt", row.attempt_id);
    bind("delivery", row.delivery_id);
    if (issue) bind("issue", String(issue));
    if (receipt?.agent && receipt.thread) bind("session", JSON.stringify([saved.node_id, receipt.agent, receipt.thread, row.attempt_id]));
    if (req.act && /^A[1-9]\d*$/.test(req.act)) bind("grant", req.act.slice(1));
  });
  return { id, row, req, rev: Number(bound.rev) };
}

function chats(core: Core, id: string) {
  return core.store.all(`select s.* from matter_events e join source_events s on e.source_id=s.id
    where e.matter_id=? and s.kind='chat' order by e.seq`, matterKey(id)).map(row => originalFact(row));
}

/** 仅把程序独立核过实际环境的交付记入已交付。未核实的状态说明仍可交给主人审核。 */
export function prepareDraft(core: Core, item: Request, text: string): Plan | undefined {
  const found = traceDelivery(core, item);
  if (!found) {
    if (item.job && core.changes && core.store.get("select 1 from deliveries where kind='change' and job_id=?", item.job))
      throw new Refused("找不到当前任务与原请求的可靠关联，不能拟稿");
    return;
  }
  const { row, id, req, rev } = found;
  const db = core.store, snapshot = loadMatter(db, id);
  if (snapshot.state !== "open" || businessHeld(core, item.job!)) throw new Refused("这件事已停或已办完，不能再交旧稿");
  if (db.get("select 1 from matter_outbox where matter_id=? and state in ('running','unknown','awaiting')", matterKey(id)))
    throw new Refused("原动作尚未核清，请先查原回执");
  const view = core.changes!.forJob(item.job!);
  if (req.dispatch !== "deploy") return;
  if (!view || view.phase !== "delivered" || !view.verdict?.live || !view.candidate?.head)
    throw new Refused("部署尚未核实，请先确认实际版本和环境");
  const env = environment(req.original.split("\n\n项目 ", 1)[0]);
  if (!env) throw new Refused("这次发布环境还没有核清");
  const ob = snapshot.obligations.length === 1 && snapshot.obligations[0];
  if (!ob || ob.target && ob.target.environment.toLowerCase() !== env) throw new Refused("没有唯一对应本次部署的沟通责任");
  const delivery: DeliveryFact = { v: MATTER_VERSION, kind: "delivery", source: "delivery", actorKey: "program",
    accountKey: req.target.nodeId, nativeId: row.attempt_id, revision: row.candidate_id!, ref: "delivery:" + row.delivery_id,
    origin: "program", chatKey: null, receivedAt: core.clock.now(), occurredAt: row.updated_at, rev, attemptRef: row.attempt_id,
    environment: env, project: req.target.cwd, commit: view.candidate.head, servedVersion: view.candidate.head, state: "succeeded" };
  recordFacts(db, [delivery], { matter: { id, goal: snapshot.goal } });
  const current = loadMatter(db, id);
  const evidence = current.events.find(e => e.evidence.kind === "delivery" && e.evidence.nativeId === row.attempt_id
    && e.evidence.revision === row.candidate_id)?.evidence;
  if (!evidence) throw new Refused("需要核对本次交付的原始版本");
  const binding: ReplyBinding = { obligationId: ob.id, request: ob.request, purpose: "notify", rev, delivery: evidence, attemptRef: row.attempt_id };
  const judgment: Judgment = { choice: "attach", candidates: [current.matterId], reason: "部署验收完成，等待确认回复", operations: [],
    next: { kind: "reply", reason: "核对发给当事人的结果" }, evidence: current.events.map(e => e.evidence),
    changes: [{ obligationId: ob.id, request: ob.request, purpose: ob.deliverableKey, proposal: "deliver", evidence: [evidence] }] };
  const facts = [...chats(core, id), delivery];
  const address = ob.beneficiary;
  const input = propose(db, current, facts, judgment, { original: address, current: address, watermarks: current.watermarks,
    facts, gap: null, request: ob.request, draft: { text, target: address, basis: judgmentBasis(current), bindings: [binding] } }, text);
  const plan = input.proposed.reply!;
  if (plan.status !== "draft") throw new Refused(plan.reason);
  const result = commitDecision(db, input);
  if (result.status !== "applied" || !result.actionRefs[0]) throw new Refused("回复依据已变化，请核对原会话");
  return { ref: result.actionRefs[0], id, job: item.job!, deliveryId: row.delivery_id, basis: plan.basis, delivery, bindings: [binding], address };
}

function judgmentBasis({ v, matterId, rev, lastSeq, decidedSeq, watermarks }: ReturnType<typeof loadMatter>) {
  return { v, matterId, rev, lastSeq, decidedSeq, watermarks };
}

export function bindDraft(core: Core, plan: Plan | undefined, turn: Turn, action: string, after: number) {
  if (!plan) return;
  const db = core.store;
  const rows = db.all(`select * from grants where id>? and action=? and kind='once' and json_extract(cause,'$.turn')=?`, after, action, turn.id);
  if (rows.length !== 1 || rows[0].state !== "card") throw new Refused("未能确认对应的新草稿，请核实已有动作");
  const row = rows[0];
  db.run("update grants set spec=json_set(spec,'$.matterRef',?) where id=?", plan.ref, row.id);
  const fingerprint = subjectVersion([row.id, row.action, row.args, row.print, row.created_at]);
  db.run("insert into matter_sends(grant_id,ref,fingerprint,plan) values(?,?,?,?)", row.id, plan.ref, fingerprint, JSON.stringify(plan));
  db.run("update matter_outbox set state='awaiting' where ref=? and state='pending'", plan.ref);
  link(core, plan.id, "grant", String(row.id), plan.delivery.rev);
}

/** 只消费有原始绑定的动作。重启、重复 tick 和迟到回执都只更新原责任，绝不发起发送。 */
export function reconcileDrafts(core: Core) {
  if (core.dead) return;
  const db = core.store;
  const rows = db.all(`select g.id,g.action,g.args,g.print,g.created_at,g.updated_at,g.state,s.ref,s.plan,s.fingerprint,o.rev,o.seq,o.state pending
    from matter_outbox o join matter_sends s on s.ref=o.ref join grants g on s.grant_id=g.id
    where o.state in ('awaiting','unknown','running') and g.state not in ('card','counting','waiting')
      and not (g.state='unclear' and o.state='unknown') and not (g.state='started' and o.state='running') limit 64`);
  for (const r of rows) db.tx(() => {
    const set = (state: string) => db.run("update matter_outbox set state=? where ref=?", state, r.ref);
    if (r.fingerprint !== subjectVersion([r.id,r.action,r.args,r.print,r.created_at])) return set("unknown");
    if (r.state === "started") return set("running");
    if (r.state === "unclear") return set("unknown");
    const plan = JSON.parse(r.plan) as Plan;
    const s = loadMatter(db, plan.id), done = r.state === "done" && core.journal.outcome(r.id) === "done";
    if (!done) {
      set(r.state === "done" ? "unknown" : "recheck");
      if (s.state === "open") db.run("update matters set next_at=?,next_ref=? where id=?", core.clock.now() + 60000,
        "原稿未确认发送，重新核对沟通责任", matterKey(plan.id));
      return;
    }
    const receipt: Fact = { v: MATTER_VERSION, kind: "receipt", source: "gate", accountKey: plan.address.accountKey,
      origin: "program", actorKey: "gate", chatKey: null, nativeId: String(r.id), revision: "1", ref: "gate:A" + r.id,
      rev: r.rev, actionRef: "A" + r.id, target: plan.address, state: "sent", bindings: plan.bindings,
      occurredAt: r.updated_at, receivedAt: core.clock.now() };
    recordFacts(db, [receipt], { matter: { id: plan.id, goal: s.goal } });
    set("done");
    if (s.rev !== r.rev || s.lastSeq !== r.seq || s.state !== "open") return;
    const current = loadMatter(db, plan.id);
    const e = current.events.find(e => e.evidence.kind === "receipt" && e.evidence.nativeId === String(r.id))?.evidence;
    if (!e) return;
    const judgment: Judgment = { choice: "attach", candidates: [current.matterId], reason: "已核实本次通知的发送回执", operations: [],
      next: { kind: "close", reason: "核对全部未决责任" }, evidence: current.events.map(e => e.evidence),
      changes: plan.bindings.map(b => ({ request: b.request, purpose: "通知", proposal: "notify", obligationId: b.obligationId, evidence: [e] })) };
    commitDecision(db, propose(db, current, [...chats(core, plan.id), plan.delivery, receipt], judgment));
  });
}
