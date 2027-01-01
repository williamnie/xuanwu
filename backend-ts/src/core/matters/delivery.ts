import type { Core } from "../core.ts";
import type { Mail } from "../inbox.ts";
import type { Turn } from "../turn.ts";
import { Refused } from "../turn.ts";
import { subjectVersion } from "../subjects.ts";
import { requestOf, type ChangeRow, type EditReceipt } from "../packages/delivery/changeRow.ts";
import { releaseEnvironment } from "../packages/delivery/deploymentRead.ts";
import { businessHeld } from "../collaboration/commands.ts";
import { linkMatter, matterKey, recordFacts } from "./store.ts";
import { commitDecision, loadMatter, proposeReply } from "./integration.ts";
import { evidence, materialsOf, sourceRisk } from "./sources.ts";
import { advance, hasDraft, progress, settle } from "./lifecycle.ts";
import { sameEvidenceBase as sameRequest } from "../communication/replies/evidence.ts";
import { belongs, matchesTarget } from "./binding.ts";
import { answeredByLooking } from "./readOnlyResult.ts";
import { acknowledgement, checkDraftScope, canClarify, claimsResult, clarifyHint, mayClarify } from "./draftScope.ts";
import { stillOwed } from "./pendingWork.ts";
import { confirmed, reference, sameTarget } from "./decisions/evidence.ts";
import { MATTER_VERSION, type AnswerBinding, type Conversation, type Obligation, type Basis, type Address, type DeliveryFact, type Fact, type Judgment, type ReplyBinding } from "./contracts.ts";

export type Request = { origin: Mail; job?: number; issue?: number; obligationId?: string; obligationIds?: string[]; todo?: number };
type Part = { job?: number; deliveryId?: string; delivery?: DeliveryFact; fingerprint: string };
export type Plan = Part & { basis: Basis; ref: string; id: string; parts: Part[];
  bindings: readonly (ReplyBinding | AnswerBinding)[]; address: Address; origin: number };
export function scope(core: Core, item: Request) {
  const ids = core.store.all(`select distinct lower(hex(matter_id)) id from matter_links
    where role='owner' and entity_type='inbox' and entity_id=? and to_rev is null
    and (? is null or exists (select 1 from matter_obligations o where o.matter_id=matter_links.matter_id and o.id=?))
    and (? is null or exists (select 1 from matter_links j where j.matter_id=matter_links.matter_id and j.role='owner'
      and j.entity_type='job' and j.entity_id=? and j.to_rev is null))
    and (? is null or exists (select 1 from matter_links t where t.matter_id=matter_links.matter_id and t.role='owner'
      and t.entity_type='todo' and t.entity_id=? and t.to_rev is null))`,
    String(item.origin.id), item.obligationId ?? null, item.obligationId ?? null,
    item.job ?? null, String(item.job), item.todo ?? null, String(item.todo));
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
  return { id, row, req, receipt, rev: Number(bound.rev) };
}

function proof(core: Core, item: Request, id: string, rev: number): DeliveryFact | undefined {
  if (!item.job || businessHeld(core, item.job)) return;
  const job = core.jobs.row(item.job);
  if (!job || job.state !== "done" || !core.store.get(`select 1 from matter_links where matter_id=? and entity_type='job'
      and role='owner' and entity_id=? and from_rev=? and to_rev is null`, matterKey(id), String(item.job), rev)) return;
  const common = { v: MATTER_VERSION, kind: "delivery", origin: "program", state: "succeeded", actorKey: "program",
    chatKey: null, receivedAt: core.clock.now(), rev } as const;
  if (job.kind !== "code" || !core.changes) {
    if (!job.result?.trim() || !job.ended_at) return;
    const version = subjectVersion([job.id,job.kind,job.result,job.ended_at]);
    return { ...common, source: "job", mode: "result", nativeId: "J"+item.job, attemptRef: "J"+item.job, revision: version,
      accountKey: "local", ref: "job:J"+item.job, environment: job.kind, occurredAt: job.ended_at,
      resultVersion: version, commit: "", servedVersion: null };
  }
  const found = traceDelivery(core, item);
  if (!found || found.rev !== rev || found.id !== id) return;
  const { row, req, receipt } = found;
  const view = core.changes.forJob(item.job);
  if (!view?.candidate || !row.candidate_id || view.phase !== "delivered" || !receipt?.ok || !view.verdict ||
      !core.store.get(`select 1 from delivery_candidates c join delivery_attempts a on a.delivery_id=c.delivery_id and a.rev=c.rev
      and a.attempt_id=c.attempt_id and a.candidate_id=c.candidate_id where c.delivery_id=? and c.rev=? and c.attempt_id=?
      and c.candidate_id=? and a.stop_requested=0`, row.delivery_id,row.rev,row.attempt_id,row.candidate_id)) return;
  const deploy = req.dispatch === "deploy" || req.limit === "deploy";
  const env = deploy ? view.verdict.releaseEnvironment ?? releaseEnvironment(req.original) : req.limit;
  if (!env || deploy && (!view.verdict.live || !view.candidate.head)) return;
  const commit = view.candidate.head ?? "";
  const delivery: DeliveryFact = { ...common, source: "delivery", accountKey: req.target.nodeId, nativeId: row.attempt_id,
    revision: row.candidate_id, ref: "delivery:" + row.delivery_id, occurredAt: row.updated_at, attemptRef: row.attempt_id,
    environment: env, project: req.target.cwd, cwd: req.target.cwd, commit, servedVersion: deploy ? commit : null,
    ...(req.limit === "deploy" || deploy ? {} : { mode: req.limit, resultVersion: subjectVersion([row.candidate_id, view.candidate]) }) };
  return confirmed(delivery) ? delivery : undefined;
}

function targets(core: Core, item: Request, delivery: DeliveryFact, obligations: readonly Obligation[], id: string) {
  // J 所属的 T 已有逐项登记时，交付只能落给它实际办理的项。显式指定另一项也不能挪用。
  const job = core.jobs.row(item.job!);
  if (job.todo != null) {
    const bindings = core.store.all(`select distinct l.role from matter_links l join matters m on m.id=l.matter_id
      join matter_links t on t.matter_id=m.id and t.entity_type='todo' and t.entity_id=l.entity_id and t.role='owner'
        and t.to_rev is null and t.from_rev=m.rev
      where m.id=? and l.entity_type='obligation_todo' and l.entity_id=? and l.to_rev is null and l.from_rev=m.rev`,
      matterKey(id), String(job.todo));
    if (bindings.length) obligations = obligations.filter(o => bindings.some(b => b.role === o.id));
  }
  const row = delivery.source === "delivery" && core.store.get<ChangeRow>("select * from deliveries where job_id=?", item.job!);
  const req = row && requestOf(row);
  const choices = obligations.filter(o => !item.obligationId || item.obligationId === o.id).filter(o => {
    const project = o.target?.project;
    const projectOK = !project || project === delivery.cwd || req && project === req.args.project;
    return projectOK && matchesTarget({ ...delivery, project: project || delivery.project }, o.target);
  });
  const targeted = choices.filter(o => o.target);
  return targeted.length ? targeted : choices;
}

/** 验收与出卡分开提交。原请求、执行尝试和候选需同时匹配，同一回执重放不改已有结论。 */
export function acceptDelivery(core: Core, item: Request) {
  const db = core.store, id = scope(core,item);
  if (!id || !item.job) return;
  return db.tx(() => {
    const snap = loadMatter(db,id);
    if (snap.state !== "open") return;
    const delivery = proof(core,item,id,snap.rev);
    if (!delivery) return;
    const existing = snap.obligations.filter(o => o.evidence.some(e => reference(e) === reference(delivery)));
    if (existing.length) return existing.length === 1 && existing[0].id;
    const choices = targets(core,item,delivery,snap.obligations,id);
    if (choices.length !== 1) return;
    const ob = choices[0];
    // 查证、只读查看和后台命令没有程序核实过的交付。先前已由代码交付核实的，补验只沿用那一份。
    if (delivery.source === "job" && core.jobs.row(item.job!).kind !== "code" && !answeredByLooking(core,id,ob))
      return ob.progress === "delivered" && ob.evidence.some(e => e.kind === "delivery" && e.source === "delivery" && e.nativeId === recheckOf(core,item.job!)) ? ob.id : undefined;
    if (ob.responsibleKey !== ob.beneficiary.accountKey || ["waived","notified","fulfilled","takenOver"].includes(ob.progress)) return;
    if (ob.target?.project) delivery.project = ob.target.project;
    const request = db.get(`select s.occurred_at from source_events s join matter_obligations o on s.id=o.request_id
      where o.matter_id=? and o.id=? and s.unavailable is null`, matterKey(id),ob.id);
    if (!request || delivery.occurredAt < request.occurred_at) return;
    const [source] = recordFacts(db,[delivery],{ matter: { id, goal: snap.goal } });
    advance(db,id,ob,"delivered",evidence(delivery));
    progress(db,id,source,"交付已核实，请核对当事人是否还在等回复",core.clock.now(),core.clock.now()+60000);
    return ob.id;
  });
}

/** 程序登记的只读补验，查的是哪一次代码交付。 */
function recheckOf(core: Core, job: number): string | undefined {
  return core.store.get("select status from journal where kind='mark' and text=? order by id desc limit 1", "chat-look:J" + job)?.status;
}

export const unfinished = "这次的活只是查证，原请求要的事还没办。先接着派工或等主人同意，真办完再给对方交代结果。要让主人知道进展用 tell_owner";
/** 这个活是查证类的，它名下的事还不能算交付。 */
export function lookedOnly(core: Core, item: Request) {
  const job = item.job && core.jobs.row(item.job), id = scope(core,item);
  if (!job || job.kind === "code" || job.state !== "done" || !id) return false;
  const open = loadMatter(core.store,id).obligations.filter(o => (!item.obligationId || o.id === item.obligationId)
    && ["pending","responded"].includes(o.progress));
  return open.length > 0 && !open.some(o => answeredByLooking(core,id,o));
}

export function waiveReply(core: Core, item: Request, reason: string) {
  const id = scope(core, item);
  if (!id) return;
  const db = core.store, snap = loadMatter(db,id);
  if (snap.state !== "open") return;
  const obs = snap.obligations.filter(o => !item.obligationId || item.obligationId === o.id);
  if (obs.length !== 1) throw new Refused("请明确这次不用回复的是哪项责任");
  const ob = obs[0];
  if (hasDraft(db, id, ob.id)) throw new Refused("请先核对原稿和回执");
  // 进度、阻塞或尚未核实交付时，仅记录本次决定，不抵销原承诺。
  if (ob.progress !== "delivered") return;
  const delivered = ob.evidence.filter(e => e.kind === "delivery").at(-1);
  if (!delivered) return;
  advance(db,id,ob,"waived",delivered,reason);
  settle(db,id);
}

export function prepareDraft(core: Core, item: Request, text: string): Plan {
  const db = core.store, id = scope(core, item);
  if (!id) throw new Refused("找不到当前任务与原请求的可靠关联，不能拟稿");
  const chosen = acceptDelivery(core,item);
  const snapshot = loadMatter(db,id), { v, rev, matterId, lastSeq, decidedSeq, watermarks } = snapshot;
  if (snapshot.state !== "open" || item.job && businessHeld(core,item.job)) throw new Refused("这件事已停或已办完，不能再交旧稿");
  if (item.job && !chosen && lookedOnly(core,item)) throw new Refused(unfinished);
  const selector = item.obligationId || chosen;
  const ids = item.obligationIds ?? (selector ? [selector] : snapshot.obligations.map(o => o.id));
  if (!ids.length || ids.length > 8 || !item.obligationIds && ids.length !== 1 || new Set(ids).size !== ids.length ||
      lastSeq !== decidedSeq || item.job && (!chosen || !ids.includes(chosen))) throw new Refused("请先核对具体责任和未处理的原件");
  const facts = materialsOf(core,id), basis = { v, rev, matterId, lastSeq, decidedSeq, watermarks };
  const parts: Part[] = [], bindings: (ReplyBinding | AnswerBinding)[] = [], conversations: Conversation[] = [];
  const changes: Judgment["changes"][number][] = [];
  for (const oid of ids) {
    const ob = snapshot.obligations.find(o => o.id === oid);
    if (!ob || ob.responsibleKey !== ob.beneficiary.accountKey || ["notified","waived","fulfilled","takenOver"].includes(ob.progress))
      throw new Refused("该项责任不属于本次答复，或已经办完");
    const address = ob.beneficiary;
    if (conversations.length && (!sameTarget(address,conversations[0].original) ||
        !sameRequest(ob.request,conversations[0].request))) throw new Refused("只能合并同一原件、同一收件人的通知");
    if (hasDraft(db,id,ob.id)) throw new Refused("原动作尚未核清，请先查原回执");
    const delivery = facts.filter((f): f is DeliveryFact => f.kind === "delivery" && f.rev === rev &&
      ob.evidence.some(e => reference(e) === reference(f))).at(-1);
    // 直接回来信人、只问清是哪个版本，不用等交付。卡照出，发出去也还欠着。
    const direct = !delivery && !item.job && !item.issue && !item.todo, clarifies = direct && mayClarify(text, ob, snapshot.obligations, ids.length);
    if ((item.job || ob.target && !clarifies || ids.length > 1) && !delivery) throw new Refused("交付尚未核实，请先确认实际结果和版本" +
      (direct && canClarify(ob, snapshot.obligations, ids.length) && !sourceRisk(db,id,ob,0) ? clarifyHint(text) : ""));
    const risk = sourceRisk(db,id,ob,delivery?.occurredAt ?? 0);
    if (risk) throw new Refused(risk);
    // 没有办成的凭据：可以问清楚、说进展，发出去也还欠着；说办好了就不出稿。
    const owed = !delivery && stillOwed(core,id,ob,item.todo);
    if (owed && claimsResult(text)) throw new Refused("这件事还没有核实过的结果，不能跟对方说办好了。可以问清楚或说明进展；真办完再交代结果");
    const deliveryId = delivery?.source === "delivery" ? delivery.ref.slice("delivery:".length) : undefined;
    const job = deliveryId ? db.get("select job_id from deliveries where delivery_id=? and attempt_id=?",deliveryId,delivery!.attemptRef)?.job_id
      : delivery?.mode === "result" ? Number(delivery.nativeId.slice(1)) : undefined;
    if (delivery && (!job || item.job && chosen === oid && job !== item.job && !(delivery.source === "delivery" && delivery.attemptRef === recheckOf(core,item.job)) || businessHeld(core,job)))
      throw new Refused("这次任务与交付不一致，请核对当前版本");
    const binding: ReplyBinding | AnswerBinding = { obligationId: ob.id, request: ob.request, rev,
      ...(delivery ? { purpose: "notify", delivery: evidence(delivery), attemptRef: delivery.attemptRef }
        : { purpose: clarifies ? "clarify" : owed || acknowledgement(text) ? "respond" : "answer" }) };
    parts.push({ job, deliveryId, delivery, fingerprint: subjectVersion(ob) });
    bindings.push(binding);
    changes.push({ obligationId: ob.id, request: ob.request, purpose: ob.deliverableKey, proposal: delivery ? "deliver" : "respond",
      evidence: delivery ? [evidence(delivery)] : [] });
    conversations.push({ original: address, current: address, watermarks, facts, gap: null, request: ob.request,
      draft: { text, target: address, basis, bindings: [binding] } });
  }
  checkDraftScope(text, parts.flatMap(part => part.delivery ? [part.delivery] : []));
  const round = db.get("select count(*) n from matter_outbox where matter_id=?", matterKey(id))!.n;
  const judgment: Judgment = { choice: "attach", candidates: [matterId], reason: "核对给当事人的回复",
    next: { kind: "reply", reason: "请主人确认这次回复" }, evidence: changes.map(c => c.request), operations: [], changes };
  const input = proposeReply(db,snapshot,conversations,judgment,round);
  const plan = input.proposed.reply!;
  if (plan.status !== "draft") throw new Refused(plan.reason);
  const result = commitDecision(db,input);
  if (result.status !== "applied" || !result.actionRefs[0]) throw new Refused("回复依据已变化，请核对原会话");
  return { ref: result.actionRefs[0], id, origin: item.origin.id, basis, ...parts[0], parts, bindings, address: conversations[0].original };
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
  link(core, plan.id, "grant", String(row.id), plan.basis.rev);
}

/** 只消费有原始绑定的动作。重启、重复 tick 和迟到回执都只更新原责任，绝不发起发送。 */
export function reconcileDrafts(core: Core) {
  if (core.dead) return;
  const db = core.store;
  const rows = db.all(`select g.id,g.action,g.args,g.print,g.created_at,g.updated_at,g.state,s.ref,s.plan,s.fingerprint,o.rev,o.seq,o.state pending
    from matter_outbox o join matter_sends s on s.ref=o.ref join grants g on s.grant_id=g.id
    where o.state in ('awaiting','unknown','running','handled') and g.state not in ('card','counting','waiting')
      and not (g.state='unclear' and o.state in ('unknown','handled')) and not (g.state='started' and o.state='running') limit 64`);
  for (const r of rows) db.tx(() => {
    const set = (state: string) => db.run("update matter_outbox set state=? where ref=?", state, r.ref);
    if (r.fingerprint !== subjectVersion([r.id,r.action,r.args,r.print,r.created_at])) return set("unknown");
    if (r.state === "started") return set("running");
    if (r.state === "unclear") return set("unknown");
    const plan = JSON.parse(r.plan) as Plan;
    const s = loadMatter(db, plan.id), done = r.state === "done" && core.journal.outcome(r.id) === "done";
    if (!done) {
      set(r.state === "done" ? "unknown" : "recheck");
      if (s.state === "open" && r.pending !== "handled") db.run("update matters set next_at=?,next_ref=? where id=?", core.clock.now() + 60000,
        "原稿未确认发送，重新核对沟通责任", matterKey(plan.id));
      return;
    }
    const receipt: Fact = { v: MATTER_VERSION, kind: "receipt", source: "gate", accountKey: plan.address.accountKey,
      origin: "program", actorKey: "gate", chatKey: null, nativeId: String(r.id), revision: "1", ref: "gate:A" + r.id,
      rev: r.rev, actionRef: "A" + r.id, target: plan.address, state: "sent", bindings: plan.bindings,
      occurredAt: r.updated_at, receivedAt: core.clock.now() };
    recordFacts(db, [receipt], { matter: { id: plan.id, goal: s.goal } });
    set("done");
    const fact = db.get("select id from source_events where source='gate' and kind='receipt' and native_id=? and account_key=?",
      String(r.id), plan.address.accountKey);
    if (!fact) return;
    const current = loadMatter(db,plan.id);
    for (const [i, binding] of plan.bindings.entries()) {
      const delivery = plan.parts?.[i]?.delivery ?? plan.delivery;
      const ob = current.obligations.find(o => o.id === binding.obligationId);
      if (!ob || current.rev !== r.rev || !sameTarget(ob.beneficiary, plan.address) || reference(ob.request) !== reference(binding.request)) continue;
      if (binding.purpose === "notify" && (!delivery || !belongs(binding,ob,current.rev,[delivery]) ||
        ob.evidence.filter(e => e.kind === "delivery").at(-1)?.nativeId !== delivery.nativeId)) continue;
      if (binding.purpose !== "notify" && (!!ob.target !== (binding.purpose === "clarify") || ob.progress === "delivered")) continue;
      advance(db,plan.id,ob,["respond","clarify"].includes(binding.purpose) ? "responded" : "notified",evidence(receipt),"已核实发送回执 A" + r.id);
    }
    progress(db,plan.id,fact.id,"收到原稿回执，核对剩余责任",core.clock.now(),core.clock.now()+60000);
    settle(db,plan.id);
    db.run("update matters set next_at=null,next_ref=null where id=? and state in ('closed','cancelled')",matterKey(plan.id));
  });
}
