import { unchecked } from "./coverage.ts";
import type { Core } from "../core.ts";
import type { Store } from "../db.ts";
import { matterKey } from "./store.ts";
import type { Evidence, Intent, Obligation } from "./contracts.ts";
import { reference } from "./decisions/evidence.ts";
import { subjectVersion } from "../subjects.ts";
import { loadMatter, saveObligations } from "./integration.ts";

export function progress(db: Store, id: string, sourceId: number, reason: string, now: number, check?: number) {
  const key = matterKey(id);
  db.run("update matter_events set status='processed' where matter_id=? and source_id=? and status='pending'", key, sourceId);
  db.run(`update matters set updated_at=?,next_at=coalesce(?,next_at),next_ref=?,
    decided_seq=coalesce((select min(seq)-1 from matter_events where matter_id=? and status='pending'),last_seq) where id=?`,
    now, check ?? null, reason, key, key);
}

export function settle(db: Store, id: string) {
  const key = matterKey(id);
  if (db.get("select 1 "+unchecked+" and m.id=? and l.entity_type='scope_point' limit 1",key)) return;
  db.run(`update matters set state='closed',next_at=null,next_ref=null where id=? and state='open' and decided_seq=last_seq
    and exists (select 1 from matter_obligations where matter_id=?)
    and not exists (select 1 from matter_obligations where matter_id=? and progress not in ('waived','notified','fulfilled'))
    and not exists (select 1 from matter_outbox where matter_id=? and state in ('running','unknown','awaiting','pending'))
    and not exists (select 1 from matter_links l join jobs j on j.id=l.entity_id where l.matter_id=?
      and l.entity_type='job' and j.state in ('running','deferred'))`, key, key, key, key, key);
}

export function intent(db: Store, id: string, rev: number, operation: Intent["operation"], actor: string,
  source: number, before: string | null, after: string | null, segment?: string) {
  const mid = matterKey(id);
  db.run(`insert into matter_intents(matter_id,rev,operation,proposer_key,source_id,segment_id,before_scope,after_scope)
    select ?,?,?,?,?,?,?,? where not exists (select 1 from matter_intents where matter_id=? and rev=? and operation=?
      and source_id=? and segment_id is ? and after_scope is ?)`,
    mid,rev,operation,actor,source,segment ?? null,before,after,mid,rev,operation,source,segment ?? null,after);
}

export function advance(db: Store, id: string, ob: Obligation, state: Obligation["progress"], proof: Evidence, reason?: string) {
  const evidence = [...ob.evidence.filter(e => reference(e) !== reference(proof)), proof];
  saveObligations(db, id, [{ ...ob, progress: state, evidence, ...(reason ? { conclusion: reason } : {}) }]);
}

export function cancelDrafts(core: Core, id: string, reason: string, obligationId?: string) {
  const db = core.store;
  const pending = db.all(`select o.ref,s.grant_id,s.plan from matter_outbox o join matter_sends s on o.ref=s.ref
    join grants g on g.id=s.grant_id where o.matter_id=? and o.state='awaiting'
    and g.state in ('card','counting','waiting')`, matterKey(id));
  for (const p of pending) {
    if (obligationId && !JSON.parse(p.plan).bindings.some((b: { obligationId: string }) => b.obligationId === obligationId)) continue;
    core.gate.cancel(p.grant_id, reason);
    db.run("update matter_outbox set state='stale' where ref=? and state='awaiting'", p.ref);
  }
}

export function hasDraft(db: Store, id: string, obligationId?: string) {
  return !!db.get(`select 1 from matter_outbox o left join matter_sends s on s.ref=o.ref
    where o.matter_id=? and o.state in ('running','unknown','awaiting') and (? is null or s.plan is null or exists
      (select 1 from json_each(s.plan,'$.bindings') b where json_extract(b.value,'$.obligationId')=?))`,
    matterKey(id), obligationId ?? null, obligationId ?? null);
}

/** 人工接手并非渠道回执。只接手原稿对应的责任，撤销也不能覆盖其后发生的真实交付。 */
export function takeOverDraft(core: Core, grant: number, handled: boolean) {
  const db = core.store;
  const row = db.get(`select o.ref,o.rev,o.state,o.matter_id,s.plan from matter_sends s join matter_outbox o on o.ref=s.ref
    join grants g on g.id=s.grant_id where g.id=? and g.state='unclear' and o.state in ('unknown','handled','awaiting','running')`,grant);
  if (!row || handled === (row.state === "handled")) return;
  const plan = JSON.parse(row.plan) as import("./delivery.ts").Plan;
  db.run("update matter_outbox set state=? where ref=?",handled ? "handled" : "unknown",row.ref);
  const current = db.get("select state,rev from matters where id=?",row.matter_id);
  if (current?.state !== "open" || current.rev !== row.rev) return;
  const reason = "主人已接手 A"+grant+"，原渠道回执仍待核实";
  const snapshot = loadMatter(db,plan.id);
  for (const [i,binding] of plan.bindings.entries()) {
    const args = [row.matter_id,binding.obligationId] as const;
    if (handled) {
      const old = snapshot.obligations.find(o => o.id === binding.obligationId);
      if (!old || !["pending","responded","delivered"].includes(old.progress) ||
          subjectVersion(old) !== plan.parts?.[i]?.fingerprint) continue;
      db.run("insert or replace into matter_takeovers values(?,?,?,?)",row.ref,binding.obligationId,old.progress,old.conclusion ?? null);
      db.run("update matter_obligations set progress='takenOver',conclusion=? where matter_id=? and id=?",reason,...args);
    } else {
      const old = db.get("select * from matter_takeovers where ref=? and obligation_id=?",row.ref,binding.obligationId);
      if (old) db.run(`update matter_obligations set progress=?,conclusion=? where matter_id=? and id=?
        and progress='takenOver' and conclusion=?`,old.progress,old.conclusion,...args,reason);
    }
  }
  db.run("update matters set next_ref=?,updated_at=? where id=?",handled ? reason : "继续核对原回执",core.clock.now(),row.matter_id);
}
