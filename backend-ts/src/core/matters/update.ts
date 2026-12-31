import { Type, type Static } from "typebox";
import type { Core } from "../core.ts";
import { Refused, type Turn } from "../turn.ts";
import { parseLocal } from "../followup/time.ts";
import { originalFact } from "./chain.ts";
import { loadMatter, saveObligations } from "./integration.ts";
import { linkMatter, matterKey, recordFacts } from "./store.ts";
import type { Evidence, Obligation } from "./contracts.ts";
import { subjectVersion } from "../subjects.ts";
import { businessPause, businessResume } from "../stop.ts";

const text = Type.String({ minLength: 1, maxLength: 300 });
export const UpdateSchema = Type.Object({
  sourceId: Type.Integer({ minimum: 1, description: "当前原件 E 后的数字，不能用邮件号替代" }),
  operation: Type.Union(["track","ignore","respond","notify","reschedule","pause","resume","resolve"].map(v => Type.Literal(v))),
  matterId: Type.Optional(text), goal: Type.Optional(text), reason: text, dueWords: Type.Optional(text),
  checkAt: Type.Optional(Type.String({ description: "复查时间 YYYY-MM-DD HH:mm" })),
  environment: Type.Optional(text), project: Type.Optional(text),
}, { additionalProperties: false });

export const GuideSchema = Type.Object({
  job: Type.String({ pattern: "^J[1-9][0-9]*$" }),
  purpose: Type.Union([Type.Literal("assess"), Type.Literal("pause"), Type.Literal("resume"), Type.Literal("cancel")]),
  branch: Type.Optional(Type.String({ maxLength: 160 })),
}, { additionalProperties: false });

export function guideJob(core: Core, turn: Turn, args: Static<typeof GuideSchema>) {
  const id = Number(args.job.slice(1));
  return args.purpose === "resume" ? businessResume(core, id, turn) : businessPause(core, id, turn, args.purpose, args.branch);
}

function sourceOf(core: Core, turn: Turn, id: number) {
  if (turn.job || turn.hand || turn.void || !turn.mails.length) throw new Refused("只能从当前来信判断事项");
  const row = core.store.get(`select * from source_events s where s.id=? and s.kind='chat' and s.unavailable is null
    and not exists (select 1 from source_events x where x.source=s.source and x.account_key=s.account_key
      and x.kind=s.kind and x.native_id=s.native_id and x.id>s.id)`, id);
  if (!row || !turn.mails.some(m => core.store.get("select 1 from source_inbox where inbox_id=? and source_id=?", m.id, id)))
    throw new Refused("这条原件不属于当前来信或已失效");
  const pack = core.packages.find(p => p.id === row.source);
  if ((turn.mails.some(m => m.channel === "承诺复查") || pack?.matterText) && pack?.matterText?.(row.source, row.account_key, row.native_id) === undefined)
    throw new Refused("来源已不可用，不能据此推进事项");
  return originalFact(row);
}

export function updateMatter(core: Core, turn: Turn, args: Static<typeof UpdateSchema>) {
  const db = core.store, f = sourceOf(core, turn, args.sourceId);
  const now = core.clock.now(), op = args.operation;
  if (op === "ignore") {
    db.run("update source_events set analysis='ignored' where id=? and analysis='pending'", args.sourceId);
    return "已核对这条消息，不改变现有事项";
  }
  const references = db.all(`select lower(hex(matter_id)) id from matter_events where source_id=?`, args.sourceId);
  if (!args.matterId && references.length > 1) throw new Refused("原消息对应多件事，请指明事项");
  const id = args.matterId ?? (references.length ? "matter:v1:" + references[0].id : "source:" + args.sourceId);
  const key = matterKey(id);
  const old = db.get("select state,goal,rev from matters where id=?", key);
  if (!old && (args.matterId || op !== "track" || !args.goal?.trim())) throw new Refused("新事项需要原消息和明确目标");
  const directNotice = f.origin === "owner" && (op === "respond" || op === "notify");
  if (old && !db.get(`select 1 from matter_events e join source_events s on s.id=e.source_id
    where e.matter_id=? and s.source=? and s.account_key=? and s.unavailable is null
      and (s.id=? or ((s.chat_key=? or ?) and (case s.origin when 'other' then s.actor_key when 'owner' then s.recipient_key end)=?))`,
    key, f.source, f.accountKey, args.sourceId, f.chatKey, Number(directNotice), f.origin === "other" ? f.actorKey : f.recipientKey)) throw new Refused("事项与原件的账号或会话不匹配");
  if (old && old.state !== "open" && !(old.state === "paused" && op === "resume")) throw new Refused("事项已停，不自动恢复");
  const goal = old?.goal ?? args.goal!.trim();
  const check = args.checkAt ? parseLocal(args.checkAt, core.todos.zone) : undefined;
  if (check !== undefined && (!Number.isFinite(check) || check <= now)) throw new Refused("请指定将来的复查时间");
  recordFacts(db, [f], { matter: { id, goal } });
  const snap = loadMatter(db, id);
  const request: Evidence = { source: f.source, accountKey: f.accountKey, kind: "chat", nativeId: f.nativeId, revision: f.revision };
  const who = f.origin === "owner" ? f.recipientKey : f.actorKey;
  let ob: Obligation | undefined;
  if (op === "track" && !snap.obligations.length && who) {
    ob = { id: subjectVersion([snap.matterId,request,goal]), request,
      beneficiary: { source: f.source, accountKey: f.accountKey, chatKey: f.chatKey, recipientKey: who },
      deliverableKey: goal, deliverable: goal, responsibleKey: f.accountKey, dueAt: check ?? null,
      dueWords: args.dueWords, progress: "pending", evidence: [],
      ...(args.environment ? { target: { environment: args.environment, project: args.project } } : {}) };
  } else if (snap.obligations.length === 1) ob = snap.obligations[0];
  if (op === "respond" || op === "notify") {
    if (!ob || f.origin !== "owner" || f.direction !== "outgoing" || f.recipientKey !== ob.beneficiary.recipientKey)
      throw new Refused("未核实主人向当事人作出的答复");
    if (op === "notify") {
      const verified = db.get(`select max(s.occurred_at) at from source_events s join matter_events e on e.source_id=s.id
        where e.matter_id=? and s.kind='delivery' and s.scope_rev=? and e.status='processed' and s.unavailable is null`, key, snap.rev);
      if (ob.progress !== "delivered" || !verified?.at || f.occurredAt < verified.at) throw new Refused("需要先核实对应版本的交付时间");
    }
    ob = { ...ob, progress: op === "notify" ? "notified" : ob.progress === "pending" ? "responded" : ob.progress,
      evidence: [...ob.evidence.filter(e => e.nativeId !== f.nativeId || e.source !== f.source), request] };
  }
  if (op === "reschedule" && !ob && !(old && !snap.obligations.length && f.origin === "owner" && check)) throw new Refused("没有唯一可改期的责任");
  if (op === "pause" || op === "resume" || op === "resolve") {
    if (turn.from !== "owner") throw new Refused("只有主人能直接暂停、恢复或结单");
    if (op === "resolve" && db.get("select 1 from matter_outbox where matter_id=? and state in ('unknown','running','awaiting')", key))
      throw new Refused("还有动作结果需要核实");
    db.run("update matters set state=? where id=?", op === "pause" ? "paused" : op === "resume" ? "open" : "closed", key);
  }
  if (ob) saveObligations(db, id, [{ ...ob, dueAt: check ?? ob.dueAt, dueWords: args.dueWords ?? ob.dueWords }]);
  if (turn.todo) linkMatter(db, id, { type: "todo", entityId: String(turn.todo), role: "owner", fromRev: snap.rev });
  db.run("update matter_events set status='processed' where matter_id=? and source_id=? and status='pending'", key, args.sourceId);
  db.run(`update matters set updated_at=?,next_at=coalesce(?,next_at),next_ref=?,
    decided_seq=coalesce((select min(seq)-1 from matter_events where matter_id=? and status='pending'),last_seq) where id=?`,
    now, check ?? null, args.reason, key, key);
  if (op === "notify" && ob && snap.obligations.length === 1) {
    // 已核实主人亲自通知，只撤下还没有开始的旧稿。不把在途或未知动作伪造成已发送。
    const pending = db.all(`select o.ref,s.grant_id from matter_outbox o join matter_sends s on o.ref=s.ref
      join grants g on g.id=s.grant_id where o.matter_id=? and o.rev=? and o.state='awaiting'
      and g.state in ('card','counting','waiting')`, key, snap.rev);
    for (const p of pending) {
      core.gate.cancel(p.grant_id, "主人已亲自通知，这份草稿不再发送");
      db.run("update matter_outbox set state='stale' where ref=? and state='awaiting'", p.ref);
    }
    db.run(`update matters set state='closed',next_at=null,next_ref=null where id=? and decided_seq=last_seq
      and not exists (select 1 from matter_outbox where matter_id=? and state in ('running','unknown','awaiting','pending'))
      and not exists (select 1 from matter_links l join jobs j on j.id=l.entity_id where l.matter_id=?
        and l.entity_type='job' and j.state in ('running','deferred'))`, key, key, key);
  }
  return "已记录事项 " + snap.matterId + (who ? "" : "，尚需核对当事人");
}
