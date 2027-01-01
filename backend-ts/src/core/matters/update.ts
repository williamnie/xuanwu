import { Type, type Static } from "typebox";
import type { Core } from "../core.ts";
import { Refused, type Turn } from "../turn.ts";
import { parseLocal } from "../followup/time.ts";
import { evidence, readChat } from "./sources.ts";
import { advance, cancelDrafts, hasDraft, intent, progress, settle } from "./lifecycle.ts";
import { holdMatter, releaseHolds } from "./holds.ts";
import { environment } from "../packages/delivery/deploymentRead.ts";
import { key as sourceKey, reference } from "./decisions/evidence.ts";
import { loadMatter, saveObligations } from "./integration.ts";
import { linkMatter, matterKey, recordFacts } from "./store.ts";
import type { ChatFact, Obligation } from "./contracts.ts";
import { subjectVersion } from "../subjects.ts";
import { faultParts, missingPart, noteParts, sameOpenScope } from "./coverage.ts";
import { missedQuestion, retireAnsweredQuestion } from "./answeredQuestion.ts";
import { deferQuestion } from "./ownerDeferral.ts";
import { supplement } from "./supplement.ts";
import { continueRelease } from "./releaseFollowup.ts";
import { continueOwner } from "./ownerFollowup.ts";
import { listOriginals } from "./originals.ts";
import { businessPause, businessResume } from "../stop.ts";

const text = Type.String({ minLength: 1, maxLength: 300 });
const operations = ["track","ignore","supplement","respond","notify","reschedule","pause","resume","resolve","suggest","adopt","withdraw","waive","fulfilled"] as const;
export const UpdateSchema = Type.Object({
  sourceId: Type.Optional(Type.Integer({ minimum: 1, description: "当前原件 E 后的数字。主人当面交代时可省略" })),
  segmentId: Type.Optional(text), obligationId: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
  rev: Type.Optional(Type.Integer({ minimum: 1 })),
  answeredQuestion: Type.Optional(Type.Object({
    todo: Type.Integer({ minimum: 1 }), questionRev: Type.Integer({ minimum: 1 }), requestId: Type.Integer({ minimum: 1 }),
  }, { additionalProperties: false, description: "只用本人原会话中已明确作答的普通沟通候选，随 respond 提交。不能授权操作" })),
  independent: Type.Optional(Type.Boolean({ description: "本人另有新事项，已核对与原调查无关才填 true" })),
  waitingForPeer: Type.Optional(Type.Boolean({ description: "对方本人答应交给主人时填 true。兑现后用 fulfilled 核对后续原件" })),
  operation: Type.Union(operations.map(v => Type.Literal(v))),
  matterId: Type.Optional(text), goal: Type.Optional(text), reason: text, dueWords: Type.Optional(text),
  checkAt: Type.Optional(Type.String({ description: "复查时间 YYYY-MM-DD HH:mm" })),
  environment: Type.Optional(text), project: Type.Optional(text),
}, { additionalProperties: false });

/** 这些改的是主人的决定，不是主人的回合一律不许。眼前情况照这份写。 */
export const OWNER_ONLY: readonly string[] = ["pause", "resume", "adopt", "withdraw", "resolve"];
export const GuideSchema = Type.Object({
  job: Type.String({ pattern: "^J[1-9][0-9]*$" }),
  purpose: Type.Union([Type.Literal("assess"), Type.Literal("pause"), Type.Literal("resume"), Type.Literal("cancel")]),
  branch: Type.Optional(Type.String({ maxLength: 160 })),
}, { additionalProperties: false });

export function guideJob(core: Core, turn: Turn, args: Static<typeof GuideSchema>) {
  const id = Number(args.job.slice(1));
  return args.purpose === "resume" ? businessResume(core, id, turn) : businessPause(core, id, turn, args.purpose, args.branch);
}

type Args = Omit<Static<typeof UpdateSchema>, "operation"> & { operation: typeof operations[number] };

export function ownerSource(core: Core, turn: Turn) {
  const mail = turn.mails.at(-1);
  if (turn.from !== "owner" || !mail || mail.who !== "owner" || turn.job || turn.hand || turn.void ||
      !core.store.get("select 1 from inbox where id=? and who='owner' and body=?", mail.id, mail.body))
    throw new Refused("需要主人当前的原话");
  const f: ChatFact = { v: 1, source: "inbox", kind: "chat", nativeId: "owner:" + mail.id, revision: "1",
    accountKey: "local", actorKey: "local", recipientKey: "local", chatKey: mail.channel, origin: "owner",
    direction: "outgoing", occurredAt: mail.said_at, receivedAt: mail.received_at, ref: "inbox:" + mail.id, text: mail.body };
  const [sourceId] = recordFacts(core.store, [f], { inboxIds: [mail.id] });
  return { sourceId, f };
}

function sourceOf(core: Core, turn: Turn, args: Args) {
  if (turn.job || turn.hand || turn.void || !turn.mails.length) throw new Refused("只能从当前来信判断事项");
  if (turn.from === "owner") {
    // 原件号只能定位旧事项，主人本轮的话才是授权及变更依据。
    if (args.sourceId && !turn.mails.some(m => core.store.get("select 1 from source_inbox where inbox_id=? and source_id=?", m.id, args.sourceId!))
      && !(args.matterId && core.store.get("select 1 from matter_events where source_id=? and matter_id=?", args.sourceId, matterKey(args.matterId))))
      throw new Refused("原件不属于指定事项");
    return ownerSource(core, turn);
  }
  const id = args.sourceId;
  if (!id) throw new Refused(`请指明当前来信的原件编号。${listOriginals(core,turn)}`);
  const row = core.store.get(`select s.*,p.segments,p.reply_to from source_events s left join source_parts p on p.source_id=s.id
    where s.id=? and s.kind='chat' and s.unavailable is null and not exists (select 1 from source_events x where x.source=s.source
      and x.account_key=s.account_key and x.kind=s.kind and x.native_id=s.native_id and x.id>s.id)`, id);
  if (!row || !turn.mails.some(m => core.store.get("select 1 from source_inbox where inbox_id=? and source_id=?", m.id, id)))
    throw new Refused(`这条原件不属于当前来信或已失效。${listOriginals(core,turn)}`);
  const f = readChat(core, row);
  if (f.unavailable || turn.mails.some(m => m.channel === "承诺复查") && !f.text.trim())
    throw new Refused("来源已不可用，不能据此推进事项");
  return { sourceId: id, f };
}

function segment(f: ChatFact, args: Args) {
  if (args.segmentId) {
    if (!f.segments?.some(s => s.id === args.segmentId)) throw new Refused("原件里没有这段话");
    return args.segmentId;
  }
  if (args.operation !== "track" || !f.segments?.length) return;
  if (f.segments.length === 1) return f.segments[0].id;
  const matches = f.segments.filter(s => [args.project, args.environment, args.goal].some(v => v && s.text.toLowerCase().includes(v.toLowerCase())));
  if (matches.length === 1) return matches[0].id;
  // 同一句也能有多项责任。没有唯一分句时保留整条原件，按具体交付物另行去重。
}

function verifyNotice(core: Core, id: string, rev: number, f: ChatFact, ob: Obligation) {
  if (!f.text.trim() || /^(?:收到|好的?|嗯|我看看|知道了|稍等|晚点|明天|我会|我准备|等我)[\s，。！,.!、]|^(?:收到|好的?|我看看|嗯|知道了)$/.test(f.text.trim()))
    throw new Refused("这条话还不能证明已经交代结果");
  const row = core.store.get(`select s.occurred_at,s.id from source_events s join matter_obligations o on o.request_id=s.id
    where o.matter_id=? and o.id=? and s.unavailable is null`, matterKey(id), ob.id);
  if (!row || sourceKey(ob.request) === sourceKey(f) || f.occurredAt < row.occurred_at)
    throw new Refused("不能用原承诺或更早的发言抵销责任");
  const delivered = core.store.get(`select s.occurred_at,json_extract(p.fact,'$.environment') env,json_extract(p.fact,'$.commit') commit_id from matter_obligations o,
    json_each(o.evidence_refs) ev join source_events s on s.native_id=json_extract(ev.value,'$.nativeId')
    and s.revision=json_extract(ev.value,'$.revision') and s.account_key=json_extract(ev.value,'$.accountKey')
    and s.source=json_extract(ev.value,'$.source') and s.kind=json_extract(ev.value,'$.kind')
    join matter_proofs p on p.source_id=s.id where o.matter_id=? and o.id=? and s.kind='delivery' and s.scope_rev=?
    and s.unavailable is null order by s.occurred_at desc limit 1`, matterKey(id), ob.id, rev);
  if (delivered) {
    const env = environment(f.text);
    const versions = f.text.match(/(?<![a-z0-9])[0-9a-f]{7,64}(?![a-z0-9])/gi) ?? [];
    if (versions.length && !/(?:已|完成|部署|发布|上线|验收|查收|收到|发给|交付|可用|生效|deployed|released|done)/i.test(f.text))
      throw new Refused("只提到版本号不能说明已通知对方");
    if (f.occurredAt <= delivered.occurred_at || env && env !== delivered.env ||
        versions.some(sha => !delivered.commit_id?.toLowerCase().startsWith(sha.toLowerCase())))
      throw new Refused("通知时间或对象与本次交付不符");
    return delivered;
  } else if (ob.target || core.store.get(`select 1 from matter_links l join jobs j on l.entity_id=j.id
      where l.matter_id=? and l.entity_type='job' and l.to_rev is null and (j.kind='code' or j.state in ('running','deferred'))`, matterKey(id)))
    throw new Refused("需要先核实对应版本的交付时间");
}

/** 免回会撤掉待发稿。对方的认收必须晚于本次结果，而且只核销明确指向的责任。 */
function verifyWaiver(core: Core, id: string, rev: number, f: ChatFact, ob: Obligation, all: readonly Obligation[], part?: string) {
  const target = ob.beneficiary;
  if (f.origin !== "other" || f.direction !== "incoming" || f.actorKey !== target.recipientKey ||
      f.source !== target.source || f.accountKey !== target.accountKey || f.chatKey !== target.chatKey ||
      ob.progress !== "delivered" || ob.responsibleKey !== f.accountKey)
    throw new Refused("请核对原当事人和已交付的责任");
  const original = f.text.split(/\n> 引用 /)[0];
  const text = (part ? f.segments?.find(s => s.id === part)?.text : original)?.trim() ?? "";
  if (!text || !original.includes(text) || /[?？]|没|失败|待确认|不(?:是|对|行)|尚未|并未|未收到|撤销|还要/.test(text))
    throw new Refused("这条话不能证明当事人已确认结果");
  const explicit = /^(?:好的?[,， ]*)?(?:不用回(?:复)?|无需回复|不必回复)(?:了|啦)?[。！!，, ]*$/.test(text);
  const proof = verifyNotice(core,id,rev,{...f,text},ob);
  const env = environment(text);
  const scoped = !!proof && !!env && env === proof.env && /部署|上线|发布|交付|验收|结果|已生效|已可用|已更新|deployed|released/i.test(text) && all.filter(o =>
    o.beneficiary.recipientKey === f.actorKey && (!o.target || o.target.environment === env)).length === 1;
  const reply = !!f.replyTo && sourceKey(f.replyTo) === sourceKey(ob.request) &&
    all.filter(o => sourceKey(o.request) === sourceKey(ob.request)).length === 1;
  if (f.replyTo && !reply || all.length > 1 && !scoped && !reply ||
      !explicit && (!/(?:已(?:经)?收到|已(?:经)?确认)/.test(text) ||
        !scoped && !reply && !text.includes(ob.deliverable)))
    throw new Refused("没有指向这项结果的免回依据，请核对具体版本或原请求");
}

/** 回应记下了，但没核实成那道题的答案。说清楚还挂着，免得主脑去结它。 */
function stillAsking(db: Core["store"], key: Buffer, rev: number, oid: string) {
  const ids = db.all(`select distinct t.id from matter_links l join todos t on l.entity_type='todo' and l.entity_id=cast(t.id as text) where l.matter_id=? and l.role='owner' and l.from_rev=? and l.to_rev is null
    and t.state='open' and t.next_kind='ask_owner' and ((select count(*) from matter_obligations where matter_id=l.matter_id)=1 or exists(select 1 from matter_links x where x.matter_id=l.matter_id
      and x.entity_type='obligation_todo' and x.entity_id=l.entity_id and x.role=? and x.from_rev=l.from_rev and x.to_rev is null)) order by t.id limit 3`, key, rev, oid).map(row => "T" + row.id);
  return ids.length ? "。" + ids.join("、") + " 还在等主人回答，这句没核实成它的答案，不要再用 save_todo 或 resolve 去结" : "";
}

export function updateMatter(core: Core, turn: Turn, input: Args) {
  // 没勾的选项和没填一样，不能当成要改责任。
  const { waitingForPeer, independent, ...rest } = input;
  const args: Args = { ...rest, ...(waitingForPeer ? { waitingForPeer } : {}), ...(independent ? { independent } : {}) };
  const result = core.store.sqlite.transaction(() => apply(core, turn, args)).immediate();
  if (args.sourceId && ["track","respond","ignore","supplement"].includes(args.operation)) turn.unresolvedSources?.delete(args.sourceId);
  if (typeof result === "string") return result;
  if (args.operation === "track" && args.sourceId && (turn.from === "other" || turn.from === "feed")) {
    (turn.trackedSources ??= new Set()).add(args.sourceId);
    if (result.oid) {
      const pending = turn.trackedObligations ??= new Map();
      const obligations = pending.get(args.sourceId) ?? new Set<string>();
      obligations.add(result.oid);
      pending.set(args.sourceId,obligations);
    }
  }
  return result.text;
}

function apply(core: Core, turn: Turn, args: Args) {
  const db = core.store, { sourceId, f } = sourceOf(core, turn, args);
  const now = core.clock.now(), op = args.operation;
  if (args.answeredQuestion && (op!=="respond" || !args.sourceId || !args.matterId || !args.rev || !args.obligationId ||
      [args.goal,args.environment,args.project,args.dueWords,args.checkAt,args.waitingForPeer,args.independent].some(v=>v!==undefined)))
    throw new Refused("核对已回答的沟通问题只用 respond、原件、事项、版本和责任编号");
  let note = "";
  const answered = args.answeredQuestion ?? (op === "respond" ? missedQuestion(core,turn,{...args,sourceId}) : undefined);
  if (op === "supplement") {
    const extra = (["goal","environment","project","dueWords","checkAt","waitingForPeer","independent"] as const).filter(k => args[k] !== undefined);
    if (extra.length) throw new Refused("补充资料不能同时变更目标、责任或复查时间，去掉 " + extra.join("、"));
    return { text: supplement(core,turn,f,sourceId,args) };
  }
  if (op === "ignore") {
    const faults=faultParts(core,f);
    if (faults.length && (!args.segmentId || faults.some(p=>p.id===args.segmentId)))
      throw new Refused("这条信直接向主人反馈了多处异常，不能因没有另行委托就略过。请按原件分句用 track 记录待核实的具体问题和复查时间，不要直接执行。");
    if (args.segmentId) {
      const {matterId,rev,segmentId}=args;
      if (!matterId || !rev || !missingPart(db,matterId,rev,sourceId,segmentId) || !f.segments?.some(s=>s.id===segmentId && s.text.trim()))
        throw new Refused("要略过某段，请先核对当前原件、事项版本和未登记的分句");
      linkMatter(db,matterId,{type:"scope_explained",entityId:String(sourceId),role:segmentId,fromRev:rev});
      settle(db,matterId);
      return "只略过指定背景分句，不影响其他责任";
    }
    db.run("update source_events set analysis='ignored' where id=? and analysis='pending'", sourceId);
    return "已核对这条消息，不改变现有事项";
  }
  if (!["owner","other"].includes(f.origin)) throw new Refused("代发、转述不能当成原请求");
  if (op === "track" && f.origin === "other") {
    const follow = continueRelease(core,turn,sourceId,f,args);
    if (follow) return follow;
  }
  const references = db.all("select lower(hex(matter_id)) id from matter_events where source_id=?", sourceId);
  if (!args.matterId && references.length > 1) throw new Refused("原消息对应多件事，请指明事项");
  const id = args.matterId ?? (references.length ? "matter:v1:" + references[0].id : "source:" + sourceId);
  const key = matterKey(id);
  const old = db.get("select state,goal,rev from matters where id=?", key);
  if (!old && !args.matterId && op !== "track") {
    const mail = turn.mails.find(m => db.get("select 1 from source_inbox where inbox_id=? and source_id=?",m.id,sourceId));
    const related = mail && turn.from !== "owner" ? core.chain.relatedTo(mail,f,sourceId) : [];
    throw new Refused(`E${sourceId} 还没归到哪件事，${op} 要填 matterId。` +
      (related.length ? "同一会话在办的：\n" + related.join("\n") + "\n" : "同一会话没有在办的事，") + "都不涉及就用 ignore，是新的事用 track 加 goal");
  }
  if (!old && (args.matterId || !args.goal?.trim())) throw new Refused("新事项需要原消息和明确目标");
  if (args.rev && args.rev !== (old?.rev ?? 1)) throw new Refused("事项版本已变化，请重新核对");
  const owner = turn.from === "owner", directNotice = f.origin === "owner" && (op === "respond" || op === "notify");
  const who = f.origin === "owner" ? f.recipientKey : f.actorKey;
  if (old && !owner && !db.get(`select 1 from matter_events e join source_events s on s.id=e.source_id
    where e.matter_id=? and s.source=? and s.account_key=? and s.unavailable is null and e.status!='superseded'
      and (s.id=? or ((s.chat_key=? or ?) and (case s.origin when 'other' then s.actor_key when 'owner' then s.recipient_key end)=?))`,
    key, f.source, f.accountKey, sourceId, f.chatKey, Number(directNotice), who)) throw new Refused("事项与原件的账号或会话不匹配");
  if (old && old.state !== "open" && !(old.state === "paused" && ["resume","resolve","withdraw"].includes(op)))
    throw new Refused("事项已停，不自动恢复");
  const goal = args.goal?.trim() || old!.goal;
  const check = args.checkAt ? parseLocal(args.checkAt, core.todos.zone) : undefined;
  if (check !== undefined && (!Number.isFinite(check) || check <= now)) throw new Refused("请指定将来的复查时间");
  if (!answered && (op === "track" || op === "respond" && args.matterId) && f.origin === "owner") {
    const linked = continueOwner(core,turn,sourceId,f,{...args, segmentId:segment(f,args)},check);
    if (linked) return linked;
  }
  recordFacts(db, [f], { matter: { id, goal } });
  const snap = loadMatter(db, id);
  const request = evidence(f, segment(f, args));
  let rev = snap.rev;
  const selected = snap.obligations.filter(o => (!args.obligationId || o.id === args.obligationId)
    && (op !== "reschedule" || !args.segmentId || o.request.segmentId === args.segmentId));
  let ob = selected.length === 1 ? selected[0] : undefined;
  if (args.obligationId && !ob) throw new Refused("该事项没有这项责任");
  if (op === "track") {
    if (!who) {
      if (f.origin !== "owner" || snap.obligations.length) throw new Refused("尚需核对当事人，不能登记承诺");
      progress(db,id,sourceId,"先核对当事人，未登记发信责任",now,check ?? now + 3600000);
      return {text: "尚需核对当事人，保留原件并安排复查：" + snap.matterId, oid: undefined};
    }
    if (args.waitingForPeer && (f.origin !== "other" || f.direction !== "incoming"))
      throw new Refused("请用对方本人的承诺原件");
    if (turn.from==="self" && turn.mails.some(m=>m.channel==="承诺复查" && db.get(
      "select 1 from commitment_checks where inbox_id=? and source_id=? and check_key like 'scope:%'",m.id,sourceId))) {
      const part=args.segmentId;
      if (!part || !args.goal?.trim() || args.matterId!==snap.matterId || args.rev!==rev || args.obligationId ||
        !turn.mails.some(m=>db.get("select 1 from commitment_checks where inbox_id=? and source_id=? and check_key=?",
          m.id,sourceId,"scope:"+key.toString("hex").toUpperCase()+":"+rev+":"+sourceId+":"+part)))
        throw new Refused("逐项核对需要当前原件的分句、目标、事项编号和版本");
      const active=sameOpenScope(core,id,rev,sourceId,f,part,goal,args);
      if (active) return active;
      const same=snap.obligations.find(o=>sourceKey(o.request)===sourceKey(request) && o.deliverableKey===goal);
      if (same && same.request.segmentId===part)
        return {text:"这一分句的目标已经登记，继续沿用原责任 "+same.id,oid:same.id};
      if (same || !missingPart(db,id,rev,sourceId,part))
        throw new Refused("该目标或分句已登记，不能重复安排");
    }
    const responsibleKey = args.waitingForPeer ? who : f.accountKey;
    const target = args.environment && { environment: environment(args.environment) ?? args.environment, ...(args.project ? { project: args.project } : {}) };
    ob = snap.obligations.find(o => reference(o.request) === reference(request) && o.deliverableKey === goal &&
      o.beneficiary.recipientKey === who);
    if (ob && ob.responsibleKey !== responsibleKey) throw new Refused("请核实这项承诺由谁兑现");
    if (ob && target && JSON.stringify(ob.target) !== JSON.stringify(target))
      throw new Refused("交付目标发生变化，请单独核对新范围");
    if (!ob) {
      ob = { id: subjectVersion([snap.matterId,request,who,goal]), request, deliverable: goal, deliverableKey: goal,
        beneficiary: { source: f.source, accountKey: f.accountKey, chatKey: f.chatKey, recipientKey: who },
        responsibleKey, dueAt: null, progress: "pending", evidence: [], ...(target ? { target } : {}) };
      intent(db, id, rev, "adopt", f.actorKey, sourceId, null, goal, request.segmentId);
    }
    noteParts(db,id,rev,sourceId,f);
    const later = turn.from==="self" && turn.channel==="承诺复查" && request.segmentId && !ob.dueAt ? now+3600000 : null;
    saveObligations(db, id, [{ ...ob, dueAt: check ?? ob.dueAt ?? later, dueWords: args.dueWords ?? ob.dueWords }]);
  } else if (op === "reschedule") {
    if (!ob && !(f.origin === "owner" && !snap.obligations.length && check)) throw new Refused("没有唯一可改期的责任");
    if (ob) saveObligations(db, id, [{ ...ob, dueAt: check ?? ob.dueAt, dueWords: args.dueWords ?? ob.dueWords }]);
  } else if (op === "fulfilled") {
    if (!ob || f.origin !== "other" || f.direction !== "incoming" || ob.responsibleKey !== f.actorKey ||
        ob.responsibleKey === ob.beneficiary.accountKey || ob.beneficiary.accountKey !== f.accountKey ||
        ob.beneficiary.source !== f.source || ob.beneficiary.chatKey !== f.chatKey ||
        !f.text.trim() || !db.get(`select 1 from matter_obligations o join source_events s on o.request_id=s.id where
          o.matter_id=? and o.id=? and s.actor_key=? and s.occurred_at<=? and s.id<>? and s.unavailable is null`,
          key,ob.id,f.actorKey,f.occurredAt,sourceId)) throw new Refused("请先核实同一位当事人的后续交付原件");
    advance(db,id,ob,"fulfilled",request,args.reason);
  } else if (op === "respond" || op === "notify") {
    if (!ob || ob.responsibleKey !== ob.beneficiary.accountKey || owner || f.origin !== "owner" || f.direction !== "outgoing" || f.recipientKey !== ob.beneficiary.recipientKey
      || f.source !== ob.beneficiary.source || f.accountKey !== ob.beneficiary.accountKey)
      throw new Refused("未核实主人向当事人作出的答复");
    if (answered) {
      retireAnsweredQuestion(core,turn,{sourceId,matterId:id,rev,obligationId:ob.id,answeredQuestion:answered});
      note = "。T" + answered.todo + " 那道沟通问题已收起，不用再 save_todo 或 resolve";
    }
    if (op === "notify") {
      verifyNotice(core, id, rev, f, ob);
      cancelDrafts(core, id, "主人已亲自通知，这份草稿不再发送", ob.id);
    }
    advance(db, id, ob, op === "notify" ? "notified" : ob.progress === "pending" ? "responded" : ob.progress, request,
      op === "notify" ? args.reason : undefined);
    if (op === "respond" && !answered) note = deferQuestion(core,turn,f,sourceId,id,rev,ob,check) ?? stillAsking(db,key,rev,ob.id);
  } else if (op === "waive") {
    if (!ob) throw new Refused("没有明确的免回依据");
    if (!owner) verifyWaiver(core, id, rev, f, ob, snap.obligations, args.segmentId);
    cancelDrafts(core, id, "这次已明确不用回复", ob.id);
    advance(db, id, ob, "waived", request, args.reason);
  } else {
    if (!owner && OWNER_ONLY.includes(op)) throw new Refused("只有主人能直接改变范围、暂停、恢复或结单");
    if (op !== "resume") holdMatter(core,id,sourceId);
    if (op === "adopt" || op === "withdraw") {
      if (op === "adopt" && !args.goal?.trim()) throw new Refused("新范围需要明确目标");
      const changed = op === "withdraw" || goal !== snap.goal;
      if (changed) {
        if (snap.obligations.length > 1 && !ob && op === "adopt") throw new Refused("请指明要变更的责任");
        rev++;
        db.run("update matters set rev=?,goal=?,state=? where id=?", rev, goal, op === "withdraw" ? "cancelled" : "open", key);
        db.run("update matter_links set to_rev=? where matter_id=? and entity_type not in ('inbox','todo') and to_rev is null", snap.rev, key);
        if (ob && op === "adopt") {
          db.run("update matter_obligations set deliverable=?,progress='pending',conclusion=null,evidence_refs='[]' where matter_id=? and id=?", goal,key,ob.id);
          db.run("delete from matter_delivery_targets where matter_id=? and obligation_id=?", key, ob.id);
          if (args.environment) db.run("insert into matter_delivery_targets values(?,?,?)", key,ob.id,
            JSON.stringify({ environment: environment(args.environment) ?? args.environment, project: args.project }));
        }
      }
    }
    if (op === "resolve" && hasDraft(db, id)) throw new Refused("还有动作结果需要核实");
    if (["pause","resume","resolve"].includes(op)) db.run("update matters set state=? where id=?",
      op === "pause" ? "paused" : op === "resume" ? "open" : "closed", key);
    if (op === "resolve") for (const outstanding of snap.obligations)
      if (!["waived","notified","fulfilled"].includes(outstanding.progress)) advance(db,id,outstanding,"waived",request,args.reason);
    if (op !== "resume") cancelDrafts(core, id, "原请求有变化，先核实新范围");
    if (owner && op !== "pause") releaseHolds(core, id, op !== "resume");
    intent(db, id, rev, op === "resolve" ? "withdraw" : op as "pause" | "resume" | "suggest" | "adopt" | "withdraw",
      f.actorKey, sourceId, snap.goal, op === "withdraw" || op === "resolve" ? null : goal, request.segmentId);
  }
  // 合批可能同时登记多件事，不能让它们都继承本轮碰巧带着的待办。
  if (turn.todo && !(op === "track" && (turn.from === "other" || turn.from === "feed")))
    linkMatter(db, id, { type: "todo", entityId: String(turn.todo), role: "owner", fromRev: rev });
  if (owner) linkMatter(db, id, { type: "turn", entityId: String(turn.id), role: "owner", fromRev: rev });
  // 补记的责任有自己的 due_at；不能让后补任务把先前安排的核对推迟。
  const prior=op==="track" && check!==undefined ? db.get("select next_at,next_ref from matters where id=?",key) : undefined;
  const earlier=prior?.next_at!=null && check!==undefined && prior.next_at<check;
  progress(db,id,sourceId,earlier?prior!.next_ref:args.reason,now,earlier?undefined:check);
  if (op === "notify" || op === "waive" || op === "fulfilled") settle(db,id);
  db.run("update matters set next_at=null,next_ref=null where id=? and state in ('closed','cancelled')", key);
  return { text: "已记录事项 " + snap.matterId + "（第 " + rev + " 版）" + (ob ? "，责任 " + ob.id : "") + note, oid: ob?.id };
}
