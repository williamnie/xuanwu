import { fauxAssistantMessage as say, fauxToolCall as call, type FauxResponseFactory } from "@earendil-works/pi-ai";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { commitmentContext, nextCommitmentAt, scanCommitments } from "../../perception/commitments/index.ts";
import { clockAt, dayAt, parseLocal } from "../../followup/time.ts";
import { FakeClock } from "../../clock.ts";
import { chatPackage } from "../../packages/chat.ts";
import type { plugged } from "../../packages/plugged.ts";
import { readChat } from "../../matters/sources.ts";
import { segments } from "../../perception/chat/evidence.ts";
import type { Sorter, To, Unsorted } from "../../sort.ts";
import type { Turn } from "../../turn.ts";
import { usageFrom } from "../../usage.ts";
import { bench } from "../bench.ts";
import { fauxBrain } from "../faux.ts";
import type { Action, Decision, readStream } from "./dingtalk.ts";

export type LoopAction = Omit<Action,"kind"> & {kind:Action["kind"] | "supplement" | "ignore"; independent?:boolean};
export type LoopDecision = Omit<Decision,"actions"> & { actions?: LoopAction[]; work?: boolean; second?: LoopAction[]; repair?: LoopAction[];
  review?: {kind:"track"|"ignore"; topic:string} };
type Options = {
  sorter?: Sorter;
  approveFakeCode?: boolean;
  audit?: boolean;
  reviewBackground?: boolean;
  onBatch?: (ids: number[], mailId: number) => void;
  /** 只用于隔离进程内检查模型输入，回放报告不会包含原文。 */
  onSorting?: (letters: Unsorted[], idsFor: (mail: number) => number[]) => void;
};
type Rows = ReturnType<typeof readStream>;
type Link = ReturnType<typeof plugged>;
type Hooks = Parameters<Link["listen"]>[0];
type Step = { name: "update_matter"|"save_todo"|"job_code"|"job_research"|"tell_owner"; args: Parameters<typeof call>[1] };
type Reply = { ok: boolean; text: string };
type Work = { i: number; kind:LoopAction["kind"]; turn: number; task?: number; job?:number; card?:number; reused?:boolean; repair?:boolean };
type Follow = {
  i:number; parent?:number; task?:number;
  status:"candidate"|"missing-parent"|"no-task"|"future"|"different-party"|"ambiguous"|"unavailable";
};
type Quality = "supplemented"|"ignored"|"confirmed-followup"|"blocked"|"internal"|"candidate"|"pending"|"registered"|"reused"|"responded";
type Reason = Follow["status"]|"unknown-recipient"|"superseded"|"scope-mismatch"|"unlinked"|"refused"|"verified"|"no-action"|"follow-only";
type Finding = {quality:Quality;reason:Reason};

// 拒绝说明有时包含私聊原文、候选目标和真实编号。只输出固定类别，不保留任何说明片段。
function reasonOf(text:string): Reason {
  if (/多项|多件|调查较多|指明|多个|明确待办|唯一对应|待核对原任务/.test(text)) return "ambiguous";
  if (/已变化|失效|已停|改版/.test(text)) return "superseded";
  if (/当事人|收件人/.test(text)) return "unknown-recipient";
  if (/匹配|账号|会话|归属|对端/.test(text)) return "different-party";
  if (/原件|请求|没有这项责任|来源/.test(text)) return "unavailable";
  if (/范围|版本|目标/.test(text)) return "scope-mismatch";
  return "refused";
}
type Source = { i:number; sourceId:number; mail:number };
const account = "simulation:only";
const rank = {keep:0,report:1,wake:2};

/**
 * 只注入渠道和模型的回执。来信从实际聊天包进入，分拣、重试、SDK 工具、关口和派工由 Core 调度。
 * 模型每步仅消费已经读到的原件和上一步结果。重试剧本只在同一封信确实重新进了主脑时使用。
 */
export async function replayLoop(rows: Rows, choices: LoopDecision[], options: Options = {}) {
  if (!rows.length || rows.some((r,j)=>r.i!==j+1 || !Number.isFinite(r.at) || j>0 && rows[j-1].at>r.at)) throw Error("实录须按时序连续编号");
  const index = new Map(rows.map(row=>[row.line.id,row]));
  const plan = new Map(choices.map(c=>[c.i,c]));
  if (index.size!==rows.length || plan.size!==choices.length || choices.some(c=>!rows[c.i-1] || !Object.hasOwn(rank,c.to))) throw Error("回放数据不完整或重复");
  // 判读文件可能来自另一进程。不允许其中自由填写的身份或正文通过诊断字段回流。
  for (const decision of choices) {
    if (!Number.isSafeInteger(decision.i)) throw Error("判读格式不正确");
    const check=decision.review;
    if (check!==undefined && (!check || !["track","ignore"].includes(check.kind) || typeof check.topic!=="string" ||
        !check.topic.trim() || check.topic.length>300 || Object.keys(check).some(k=>k!=="kind"&&k!=="topic"))) throw Error("复查格式不正确");
    for (const actions of [decision.actions,decision.second,decision.repair]) {
      if (actions!==undefined && (!Array.isArray(actions) || actions.length>24 || actions.some(a=>
        !a || !["work","check","promise","question","follow","respond","supplement","ignore"].includes(a.kind) ||
        typeof a.topic!=="string" || [a.parent,a.parentItem,a.segment].some(n=>n!=null && !Number.isSafeInteger(n)))))
        throw Error("判读格式不正确");
    }
  }
  const clock = new FakeClock(rows[0].at);
  let external = 0, approved = 0, modelCalls = 0, summaries = 0;
  const deny = () => { external++; throw Error("演练禁止访问外部"); };
  let hooks!: Hooks, flush!: (key:string)=>void;
  const link = { source:{catch_up:"history"}, listen(h:Hooks) { hooks=h; h.up(account); return ()=>{}; },
    history:deny, send:deny, person:deny, media:deny } as unknown as Link;
  const batches: { mail:number; ids:number[]; to:To; at:number }[] = [];
  const problems: { i:number; stage:string; turn?:number; reason?:Reason }[] = [];
  const turns: { id:number; ids:number[]; mails:number[]; at:number; retry:boolean; retryIds:number[] }[] = [];
  const actions: Work[] = [];
  const findings = new Map<Work,Finding>();
  const visited = new Set<number>();
  const follow:Follow[]=[], responded:number[]=[], confirmedFollowup:number[]=[];
  const supplemented:number[]=[], ignored:number[]=[];
  const work=new Set<number>();
  const interceptions=new Map<Work,{error:typeof problems[number];fixes:Work[]}>();
  const attemptedRepair=new Set<number>();
  const fake = await fauxBrain([], "replay-main");
  const back = await fauxBrain([], "replay-compact");
  const sort: Sorter = async (letters,desk,signal) => {
    const current = new Map(letters.map(l=>[l.id,sourcesFor(l.id)]));
    const idsFor = (mail:number) => (current.get(mail) ?? []).map(r=>r.i);
    for (const l of letters) options.onBatch?.(idsFor(l.id), l.id);
    options.onSorting?.(letters,idsFor);
    const answer = options.sorter ? await options.sorter(letters,desk,signal) : new Map(letters.map(l=>{
      const to = idsFor(l.id).reduce<To>((a,i)=>{
        const b=plan.get(i)?.to ?? "keep";
        return rank[a]>=rank[b] ? a : b;
      },"keep");
      const work = current.get(l.id)!.filter(r=>plan.get(r.i)?.work).map(r=>r.sourceId);
      return [l.id,{to,why:"独立判读",work}] as const;
    }));
    for (const l of letters) {
      const ids=idsFor(l.id);
      if (!ids.length || !answer.has(l.id)) problems.push({i:ids[0]??0,stage:"sort"});
      const decision=answer.get(l.id);
      if (decision?.to==="wake") {
        const asked=(decision as {work?:number[]}).work;
        for (const s of current.get(l.id)!) if (asked?.includes(s.sourceId)) work.add(s.i);
      }
      batches.push({mail:l.id,ids,to:decision?.to ?? "wake",at:clock.now()});
    }
    return answer;
  };
  const b = await bench({ clock, brain:fake.brain, sorter:sort });
  const { core } = b, db = core.store;
  function sourcesFor(mail:number): Source[] {
    const raw = db.all<{native_id:string; id:number}>(`select s.id, s.native_id from source_inbox m join source_events s on m.source_id=s.id
      where m.inbox_id=? and s.source='dingtalk' and s.kind='chat' order by s.id`,mail);
    return raw.flatMap(s=>{
      const row=index.get(s.native_id);
      return row && row.at<=clock.now() ? [{mail,i:row.i,sourceId:s.id}] : [];
    });
  }
  const n = (table:string) => Number(db.get("select count(*) n from "+table)!.n);
  const latest = (table:string) => Number(db.get("select max(id) id from "+table)!.id ?? 0);
  // 分拣给出的 parent 是待核线索。仅只读交叉检查，不代替主脑确认、核销或改状态。
  function candidate({i,sourceId}:Source, parent?:number): Follow {
    const base={i,parent};
    if (!parent || !rows[parent-1]) return {...base,status:"missing-parent"};
    if (parent>=i) return {...base,status:"future"};
    const earlier=db.get("select * from source_events where source='dingtalk' and kind='chat' and native_id=? order by id desc limit 1",rows[parent-1].line.id);
    const current=db.get("select * from source_events where id=?",sourceId);
    if (!earlier || !current || earlier.unavailable || current.unavailable || earlier.occurred_at>current.occurred_at ||
      readChat(core,earlier).unavailable || readChat(core,current).unavailable) return {...base,status:"unavailable"};
    const peer=(r:typeof current)=>r.origin==="other" && r.direction==="incoming" ? r.actor_key :
      r.origin==="owner" && r.direction==="outgoing" ? r.recipient_key : null;
    if (!peer(current) || peer(current).startsWith("name:") || current.source!==earlier.source ||
        current.account_key!==earlier.account_key || current.chat_key!==earlier.chat_key || peer(current)!==peer(earlier))
      return {...base,status:"different-party"};
    const targets=db.all(`select distinct t.id, m.id mid from matter_events e join matters m on e.matter_id=m.id
      join matter_links l on l.matter_id=m.id and l.entity_type='todo' and l.role='owner' and l.to_rev is null and l.from_rev=m.rev
      join todos t on t.id=cast(l.entity_id as integer) and t.state='open'
      where e.source_id=? and e.status!='superseded' and m.state in ('open','paused') limit 2`,earlier.id);
    return targets.length===1 ? {...base,status:"candidate",task:targets[0].id}
      : {...base,status:targets.length?"ambiguous":"no-task"};
  }
  /** 补充只能定位一个已绑定任务的有效责任，原则比只读线索更严。 */
  function supplementTarget(source:Source,a:LoopAction) {
    const parent=a.parent;
    const link=candidate(source,parent);
    if (!parent || link.status!=="candidate" && link.status!=="ambiguous") return {reason:link.status};
    const original = rows[parent-1];
    const entries=db.all<{mid:string; rev:number; oid:string; progress:string}>(`select lower(hex(m.id)) mid,m.rev,o.id oid,o.progress
      from source_events s join matter_events e on e.source_id=s.id join matters m on m.id=e.matter_id
      join matter_obligations o on o.matter_id=m.id
      where s.source='dingtalk' and s.native_id=? and s.kind='chat' and s.unavailable is null
      and e.status='processed' and m.state='open' order by o.rowid`,original.line.id);
    if (!entries.length) return {reason:"no-task" as const};
    if (new Set(entries.map(r=>r.mid)).size!==1 || entries.length>1 && !a.parentItem) return {reason:"ambiguous" as const};
    const target=entries[(a.parentItem ?? 1)-1];
    if (!target || !["pending","responded","delivered"].includes(target.progress)) return {reason:"unavailable" as const};
    const mappings=db.all<{id:number}>(`select distinct t.id from matter_links l join todos t on t.id=cast(l.entity_id as integer)
      join matter_links direct on direct.matter_id=l.matter_id and direct.entity_type='todo' and direct.role='owner'
        and direct.entity_id=l.entity_id and direct.to_rev is null and direct.from_rev=l.from_rev
      where lower(hex(l.matter_id))=? and l.entity_type='obligation_todo' and l.role=? and l.from_rev=?
        and t.state='open' and l.to_rev is null limit 2`,target.mid,target.oid,target.rev);
    if (mappings.length!==1) return {reason:mappings.length ? "ambiguous" as const : "no-task" as const};
    return {target,task:mappings[0].id};
  }
  // 群中主人自己说的话没有收件人，不能据此产生任何外发或替人作答的责任。
  function personalNote({i,sourceId}:Source, parent:number|undefined) {
    if (!parent || parent>=i || !rows[parent-1]) return false;
    const {line}=rows[i-1], hints=line.hints;
    if (line.chat.type!=="group" || !line.is_self || hints.delegated || hints.quoted || hints.quoted_open_id ||
        hints.quoted_message_id || hints.at_all || Array.isArray(hints.mention_keys) && hints.mention_keys.length) return false;
    return !!db.get(`select 1 from source_events s join source_events prior
      on prior.source=s.source and prior.account_key=s.account_key and prior.chat_key=s.chat_key
      and prior.actor_key=s.actor_key and prior.kind='chat' and prior.origin='owner' and prior.direction='outgoing'
      and prior.unavailable is null and prior.occurred_at<=s.occurred_at
      left join source_parts x on x.source_id=s.id
      where s.id=? and s.kind='chat' and s.origin='owner' and s.direction='outgoing' and s.recipient_key is null
      and s.unavailable is null and x.reply_to is null and prior.native_id=?`,sourceId,rows[parent-1].line.id);
  }

  function *perform(turn:Turn, source:Source, a:LoopAction, repair=false): Generator<Step,void,Reply> {
    const { i,sourceId }=source;
    const progress:Work={i,kind:a.kind,turn:turn.id,...(repair?{repair:true}:{})};
    actions.push(progress);
    const fail = (stage:string, reason:Reason="unlinked") => {
      problems.push({i,stage,turn:turn.id,reason});
      findings.set(progress,{quality:"blocked",reason});
    };
    if (a.kind==="follow") {
      const link=candidate(source,a.parent);
      follow.push(link);
      findings.set(progress,{quality:link.status==="candidate" ? "candidate" : "pending",reason:link.status});
      return;
    }
    if (a.kind==="supplement" || a.kind==="ignore") {
      const pending=(reason:Reason)=>{findings.set(progress,{quality:"pending",reason});};
      const before=()=>["todos","jobs","grants","matter_obligations"].map(n).join("/");
      const counts=before();
      if (a.kind==="ignore") {
        const result=yield {name:"update_matter",args:{operation:"ignore",sourceId,reason:a.topic}};
        if (counts!==before()) return fail("ignore-side-effect");
        if (!result.ok) return pending(reasonOf(result.text));
        if (!db.get("select 1 from source_events where id=? and unavailable is null and analysis='ignored'",sourceId))
          return pending("unlinked");
        ignored.push(i);
        findings.set(progress,{quality:"ignored",reason:"verified"});
        return;
      }
      const selected=supplementTarget(source,a);
      if (!selected.target) return pending(selected.reason);
      const {mid,rev,oid}=selected.target;
      const result=yield {name:"update_matter",args:{operation:"supplement",sourceId,matterId:"matter:v1:"+mid,
        rev,obligationId:oid,reason:a.topic}};
      if (counts!==before()) return fail("supplement-side-effect");
      if (!result.ok) return pending(reasonOf(result.text));
      const attached=db.get(`select 1 from matter_events e join source_events s on s.id=e.source_id
        join matters m on m.id=e.matter_id join matter_obligations o on o.matter_id=m.id
        join matter_links l on l.matter_id=m.id and l.entity_type in ('supplement','deferral_ack') and l.role=o.id
          and l.to_rev is null and l.from_rev=m.rev and l.entity_id=cast(s.id as text)
        where e.source_id=? and lower(hex(m.id))=? and e.status='processed' and s.analysis='attached'
          and s.unavailable is null and m.rev=? and o.id=? and o.progress=?`,sourceId,mid,rev,oid,selected.target.progress);
      if (!attached) return pending("unlinked");
      progress.task=selected.task;
      supplemented.push(i);
      findings.set(progress,{quality:"supplemented",reason:"verified"});
      return;
    }
    if (a.kind==="respond") {
      const prior = a.parent && a.parent < i ? rows[a.parent-1] : undefined;
      const list = prior ? db.all<{mid:string; id:string}>(`select lower(hex(o.matter_id)) mid,o.id from matter_obligations o
        join source_events s on s.id=o.request_id where s.source='dingtalk' and s.native_id=? and s.unavailable is null order by o.rowid`,prior.line.id) : [];
      const ob = a.parentItem ? list[a.parentItem-1] : list.length===1 ? list[0] : undefined;
      if (!ob) {
        fail("respond-target", list.length>1 ? "ambiguous" : "no-task");
        if (!repair && !attemptedRepair.has(i) && list.length===0 && personalNote(source,a.parent)) {
          attemptedRepair.add(i);
          const error=problems.at(-1)!, before=actions.length, fixes=plan.get(i)?.repair ?? [];
          // 不自行猜测下一步。一次独立复判最多登记一条仅供本人跟进的承诺。
          const fix=fixes[0];
          if (fixes.length===1 && (fix.kind==="follow" || fix.kind==="promise" && !fix.environment && !fix.independent)) {
            const counts=()=>["matter_obligations","jobs","grants"].map(n).join("/");
            const guard=counts();
            yield* perform(turn,source,fix,true);
            const applied=actions[before];
            if (counts()!==guard || fix.kind==="promise" && findings.get(applied)?.quality!=="internal") {
              findings.set(applied,{quality:"blocked",reason:"unknown-recipient"});
              problems.push({i,turn:turn.id,stage:"internal-only",reason:"unknown-recipient"});
            }
          }
          interceptions.set(progress,{error,fixes:actions.slice(before)});
        }
        return;
      }
      const result = yield {name:"update_matter",args:{operation:"respond",sourceId,matterId:"matter:v1:"+ob.mid,obligationId:ob.id,reason:a.topic}};
      if (!result.ok || !db.get("select 1 from matter_obligations where lower(hex(matter_id))=? and id=? and progress='responded'",ob.mid,ob.id)) fail("respond", result.ok ? "unlinked" : reasonOf(result.text));
      else { responded.push(i); findings.set(progress,{quality:"responded",reason:"verified"}); }
      return;
    }
    const part = a.segment ? segments(rows[i-1].line.text)?.[a.segment-1] : undefined;
    if (a.segment && !part && a.segment !== 1) return fail("segment");
    const update = yield {name:"update_matter",args:{operation:"track",sourceId,goal:a.topic,reason:"本轮消息中需要办理",
      ...(a.environment ? {environment:a.environment} : {}), ...(part ? {segmentId:part.id} : {}),
      ...(a.independent===true ? {independent:true} : {})}};
    if (!update.ok) {
      const reason=reasonOf(update.text);
      fail("track",reason);
      // 只消费这一次真实的拒绝，绝不能因为判读文件提供了候选就提前改变首轮。
      if (!repair && !attemptedRepair.has(i) && reason==="ambiguous" &&
          /待核对原任务|答复可能对应多项调查|发布目标还没唯一对应/.test(update.text)) {
        attemptedRepair.add(i);
        const error=problems.at(-1)!;
        const before=actions.length;
        for (const fix of plan.get(i)?.repair ?? []) yield* perform(turn,source,fix,true);
        interceptions.set(progress,{error,fixes:actions.slice(before)});
      }
      return;
    }
    const old = latest("todos");
    const saved = yield {name:"save_todo",args:{sourceId,title:a.topic,want:a.topic,next:"do_now",next_step:"核实需求"}};
    if (!saved.ok) return fail("todo",reasonOf(saved.text));
    const found = /待办\s*T(\d+)/.exec(saved.text);
    const task = found && Number(found[1]);
    if (!task || !db.get("select 1 from todos where id=?",task)) return fail("todo-id");
    progress.task=task;
    if (task<=old) {
      progress.reused=true;
      const links = db.all(`select l.entity_type from matter_links l join matter_obligations o
        on l.matter_id=o.matter_id and l.role=o.id join source_events s on s.id=cast(l.entity_id as integer)
        join matter_links t on t.matter_id=l.matter_id and t.role=o.id and t.entity_type='obligation_todo'
          and t.to_rev is null and t.from_rev=l.from_rev and t.entity_id=?
        where l.entity_id=? and l.to_rev is null and s.unavailable is null
        and ((l.entity_type='owner_response' and s.origin='owner' and o.progress='responded')
          or (l.entity_type='request_followup' and s.origin='other' and o.progress in ('pending','responded')))`,
        String(task),String(sourceId));
      if (!/沿用原待办/.test(saved.text) || links.length!==1) fail("unexpected-reuse");
      else if (links[0].entity_type==="request_followup") {
        confirmedFollowup.push(i); findings.set(progress,{quality:"confirmed-followup",reason:"verified"});
      } else { responded.push(i); findings.set(progress,{quality:"reused",reason:"verified"}); }
      return;
    }
    const internal=!!db.get("select 1 from source_events where id=? and origin='owner' and recipient_key is null",sourceId);
    findings.set(progress, internal ? {quality:"internal",reason:"unknown-recipient"} : {quality:"registered",reason:"verified"});
    if (a.kind!=="work" && a.kind!=="check") return;
    const job = yield {name:a.kind==="work"?"job_code":"job_research",args:{task:a.topic,todo:"T"+task}};
    if (!job.ok) return fail("job",reasonOf(job.text));
    if (a.kind==="work") {
      const card = core.gate.open().find(item=>item.action==="job_code" && item.todo===task && item.state==="card");
      if (!card) return fail("approval-card");
      progress.card=card.id;
    } else {
      const actual = db.get("select id from jobs where todo=? and kind='research'",task);
      if (!actual || !b.world.jobs.has("J"+actual.id)) return fail("launch");
      progress.job=actual.id;
    }
  }

  const background=new Set<number>(), reviewed=new Set<number>();
  const scheduled:number[]=[], reviewIgnored:number[]=[], reviewProblems:{i:number;reason:string}[]=[];
  let reviewTurns=0;
  // 只有本次模型输入中实际显示的原件才算可见，且必须在当前复查信的原件列表中。
  function *review(turn:Turn, sources:Source[], input:string):Generator<Step,void,Reply> {
    reviewTurns++;
    const visible=new Set(input.split("\n"));
    const ids=new Set<number>();
    for (const line of commitmentContext(core,turn).split("\n")) {
      if (!line.startsWith('{"sourceId":')) continue;
      const id=Number(JSON.parse(line).sourceId);
      if (visible.has(line)) ids.add(id);
      else reviewProblems.push({i:sources.find(s=>s.sourceId===id)?.i ?? 0,reason:"not-in-model"});
    }
    const stamp=clock.now()+3600_000,zone=core.todos.zone;
    const checkAt=dayAt(stamp,zone)+" "+clockAt(stamp,zone);
    for(const {i,sourceId} of sources) {
      if (!ids.has(sourceId) || background.has(i)) continue;
      background.add(i);
      const decision=plan.get(i)?.review;
      if (!decision || !db.get(`select 1 from source_events s where id=? and analysis='pending' and unavailable is null
          and not exists(select 1 from matter_events e where e.source_id=s.id)`,sourceId)) continue;
      reviewed.add(i);
      const {kind,topic}=decision;
      const previous=()=>["todos","jobs","grants"].map(n).join("/");
      const before=previous();
      const result=yield {name:"update_matter",args:{operation:kind,sourceId,reason:"后台核实原件",
        ...(kind==="track"?{goal:topic,checkAt}:{})}};
      if (before!==previous()) reviewProblems.push({i,reason:"side-effect"});
      else if (!result.ok) reviewProblems.push({i,reason:reasonOf(result.text)});
      else if(kind==="ignore") {
        if (db.get("select 1 from source_events where id=? and analysis='ignored' and unavailable is null",sourceId))
          reviewIgnored.push(i);
        else reviewProblems.push({i,reason:"not-ignored"});
      } else {
        const found=db.get(`select 1 from matters m join matter_events e on e.matter_id=m.id
          join source_events s on s.id=e.source_id where s.id=? and s.analysis='attached' and s.unavailable is null
          and e.status='processed' and m.state='open' and m.goal=? and m.next_at=? and m.next_at>?
          and (s.origin='owner' and s.recipient_key is null or exists(select 1 from matter_obligations o
            where o.matter_id=m.id and o.request_id=s.id and o.progress='pending' and o.deliverable=?))`,
          sourceId,topic.trim(),parseLocal(checkAt,zone),clock.now(),topic.trim());
        if (found) scheduled.push(i);
        else reviewProblems.push({i,reason:"not-scheduled"});
      }
    }
  }

  function *script(turn:Turn,messages:Parameters<FauxResponseFactory>[0]["messages"]):Generator<Step,void,Reply> {
    const sources = turn.mails.flatMap(m=>sourcesFor(m.id));
    if (turn.from==="self" && turn.mails[0]?.channel==="承诺复查") {
      // 收件、分拣和模型完成各有自己的时钟。以本次实际发给模型的 view 为准，不读取上一轮或外层的状态。
      const message=messages[messages.length-1];
      const shown=message?.role==="user" ? message.content : "";
      const input=typeof shown==="string" ? shown : shown.map(p=>p.type==="text" ? p.text : "").join("\n");
      return yield* review(turn,sources,input);
    }
    const retryIds=sources.filter(s=>visited.has(s.mail) && db.get("select 1 from first_request_checks where inbox_id=? and source_id=? and stage='retry'",s.mail,s.sourceId)).map(s=>s.i);
    turns.push({id:turn.id,ids:sources.map(r=>r.i),mails:turn.mails.map(m=>m.id),at:clock.now(),retry:retryIds.length>0,retryIds});
    if (turn.from!=="other" && turn.from!=="feed") return;
    for (const source of sources) {
      const choice=plan.get(source.i);
      const steps=visited.has(source.mail) ? retryIds.includes(source.i) ? choice?.second : undefined : choice?.actions;
      for (const action of steps??[]) yield* perform(turn,source,action);
    }
    for (const mail of turn.mails) visited.add(mail.id);
    if (actions.some(a=>a.turn===turn.id && a.card)) {
      const answer = yield {name:"tell_owner",args:{reply:"wants_action",text:"收到代码任务，等待确认后开始处理。"}};
      if (!answer.ok) problems.push({i:sources[0]?.i??0,turn:turn.id,stage:"explain-card"});
    }
  }

  let scriptId=0, underway: ReturnType<typeof script> | undefined;
  const maxCalls=Math.max(60,rows.length*24);
  const answer: FauxResponseFactory = context => {
    const turn=core.loop.current;
    if (!turn || ++modelCalls>maxCalls) throw Error("回放超过主脑调用上限");
    if (turn.id!==scriptId) {
      scriptId=turn.id; underway=script(turn,context.messages);
    }
    const result=context.messages.findLast(m=>m.role==="toolResult");
    const text=result?.content.map(c=>c.type==="text"?c.text:"").join("")??"";
    const step=underway!.next({ok:!result?.isError && !text.startsWith("没做："),text});
    return step.done ? say("") : say(call(step.value.name,step.value.args),{stopReason:"toolUse"});
  };
  const runtime=fake.brain.runtime, stream=runtime.streamSimple.bind(runtime);
  runtime.streamSimple=(model,context,options)=>{
    if (usageFrom.getStore()?.source==="context") {
      summaries++;
      back.add(say("演练恢复时请按当前原件和数据库中的待办继续核对。"));
      return back.brain.runtime.streamSimple(back.brain.model,context,options);
    }
    return stream(model,context,options);
  };
  fake.add(...Array.from({length:maxCalls},()=>answer));
  const attempted=new Set<number>();
  const settle = async () => {
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      await Promise.race([(async()=>{
        await core.idle();
        if (!options.approveFakeCode) return;
        for (const a of actions) {
          if (!a.card || attempted.has(a.card)) continue;
          attempted.add(a.card);
          const card=core.gate.row(a.card);
          if (!core.options.simulated || core.changes || card?.action!=="job_code" || card.todo!==a.task ||
              !core.gate.approve(a.card) || core.gate.approve(a.card)) {
            problems.push({i:a.i,turn:a.turn,stage:"approval",reason:"refused"});
            findings.set(a,{quality:"blocked",reason:"refused"}); continue;
          }
          approved++;
          await b.settle();
          const job=db.get("select id from jobs where kind='code' and todo=?",a.task!);
          if (!job || !b.world.jobs.has("J"+job.id)) {
            problems.push({i:a.i,turn:a.turn,stage:"launch",reason:"unlinked"});
            findings.set(a,{quality:"blocked",reason:"unlinked"});
          }
          else a.job=job.id;
        }
        await core.idle();
      })(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("回放主脑超时")),20000);})]);
    } finally {clearTimeout(timer);}
  };

  const pending=new Map<string,{first:number;due:number}>();
  const until=async(at:number)=>{
    for (const [key,{due}] of [...pending].filter(([,p])=>p.due<=at).sort((a,b)=>a[1].due-b[1].due)) {
      clock.set(due); flush(key); pending.delete(key); await settle();
    }
  };
  try {
    core.plug(chatPackage({plugin:"dingtalk",name:"钉钉",work:b.dir,dir:b.dir,home:b.dir,clock,settings:{on:true,set:{}},
      quiet:[3600000,3600000],catchUpAfter:3600000,link,onFlush(f){flush=f;}}));
    for (const {at,line} of rows) {
      await until(at);
      clock.set(at); hooks.event(line,account);
      const prior=pending.get(line.chat.key), first=prior?.first??at;
      pending.set(line.chat.key,{first,due:Math.min(first+180000,at+45000)});
      if (core.sorting.busy || core.loop.busy) await settle();
    }
    await until(Infinity);
    const count=()=>["todos","jobs","inbox","source_events","matter_obligations","grants"].map(n);
    const before=count();
    for (const {line} of rows) hooks.event(line,account);
    for (const key of new Set(rows.map(r=>r.line.chat.key))) flush(key);
    await settle();
    const repeats=count().reduce((sum,x,i)=>sum+Math.abs(x-before[i]),0);
    const toolTotal=()=>Number(db.get("select count(*) n from journal where kind='call'")!.n);
    const foregroundCalls=modelCalls, foregroundTools=toolTotal(), foregroundSummaries=summaries;
    const foregroundObligations=n("matter_obligations");
    if(options.reviewBackground) {
      clock.set(clock.now()+601_000);
      for(let pass=0; (nextCommitmentAt(core)??Infinity)<=clock.now(); pass++) {
        if (pass>rows.length+1) { reviewProblems.push({i:0,reason:"batch-limit"}); break; }
        scanCommitments(core);
        core.loop.kick();
        await settle();
        if (db.get("select 1 from inbox where channel='承诺复查' and state in ('new','taken','oversize')")) {
          reviewProblems.push({i:0,reason:"unfinished"}); break;
        }
      }
    }
    const reviewSkipped=options.reviewBackground?choices.filter(c=>c.review && !reviewed.has(c.i)).map(c=>c.i):[];
    const taskAudit=actions.flatMap(a=>{
      if (!a.task) return [];
      const rows=db.all<{mid:string;native:string}>(`select distinct lower(hex(m.matter_id)) mid,s.native_id native
        from matter_links m join matter_events e on e.matter_id=m.matter_id join source_events s on s.id=e.source_id
        where m.role='owner' and m.entity_type='todo' and m.entity_id=? and m.to_rev is null and s.kind='chat'
        and e.status!='superseded' order by s.id`,String(a.task));
      const sources=rows.flatMap(r=>index.get(r.native)?.i??[]);
      const mismatch = (stage:string) => {
        problems.push({i:a.i,turn:a.turn,stage,reason:"unlinked"});
        findings.set(a,{quality:"blocked",reason:"unlinked"});
      };
      if (!sources.includes(a.i) || new Set(rows.map(r=>r.mid)).size!==1) mismatch("association");
      if (a.job && !db.get("select 1 from matter_links where entity_type='job' and entity_id=? and role='owner' and to_rev is null and lower(hex(matter_id))=?",String(a.job),rows[0]?.mid??""))
        mismatch("job-association");
      return [{i:a.i,task:a.task,job:a.job,card:a.card,sources}];
    });
    for (const m of db.all("select id from inbox where state in ('sorting','new','taken','oversize')"))
      problems.push({i:sourcesFor(m.id)[0]?.i??0,stage:"unfinished"});
    const repaired:number[]=[];
    const intercepts=[...interceptions.values()].map(({error,fixes})=>{
      // 首次拒绝留在完整审计里。只有新动作的落库、审批与关联检查全部通过，才从未解决清单移走。
      const fixed=fixes.length>0 && fixes.every(f=>["registered","reused","responded","confirmed-followup","supplemented","ignored","internal"].includes(findings.get(f)?.quality ?? ""));
      if (fixed) {
        repaired.push(error.i);
        const at=problems.indexOf(error);
        if (at>=0) problems.splice(at,1);
      }
      return {...error,fixed};
    });
    const audit = actions.map(a=>({...a,...(findings.get(a) ?? {quality:"blocked",reason:"unlinked"} as Finding)}));
    function check(i:number, turn?:number) {
      const choices=audit.filter((a,j)=>a.i===i && (turn===undefined || a.turn===turn) &&
        !(interceptions.has(actions[j]) && repaired.includes(i)));
      const denied=choices.find(a=>a.quality==="blocked");
      if (denied) return {status:"unresolved",reason:denied.reason};
      const registered=choices.find(a=>a.quality==="registered" || a.quality==="internal");
      if (registered) return {status:"registered",reason:registered.reason};
      if (choices.some(a=>a.quality==="reused" || a.quality==="confirmed-followup")) return {status:"reused",reason:"verified"};
      const clarification=choices.find(a=>a.kind!=="follow" && a.quality==="pending");
      if (clarification) return {status:"unresolved",reason:clarification.reason};
      if (choices.some(a=>a.quality==="supplemented")) return {status:"supplemented",reason:"verified"};
      if (choices.some(a=>a.quality==="ignored")) return {status:"ignored",reason:"verified"};
      if (choices.some(a=>a.quality==="responded")) return {status:"responded",reason:"verified"};
      return {status:"unresolved",reason:choices.length ? choices.every(a=>a.kind==="follow") ? "follow-only" : "unlinked" : "no-action"};
    }
    const rechecks=turns.flatMap(turn=>turn.retryIds.map(i=>({i,turn:turn.id,...check(i,turn.id)})));
    const unhandled=[...work].filter(i=>{
      const retry=rechecks.find(r=>r.i===i);
      return (retry??check(i)).status==="unresolved";
    });
    const proactive=db.get("select count(*) n from conversation where how='proactive'")!.n;
    const raw=new Database(join(b.dir,"dingtalk.db"),{readonly:true});
    try {
      const received=rows.map(({i,line})=>{
        const saved=raw.query("select mine,call from messages where source=?").get(line.id) as {mine:number;call:number}|null;
        return {i,mine:saved?.mine,call:saved?.call};
      });
      return {received,stored:received.filter(r=>r.mine!==undefined).length,sources:n("source_events"),
        external,approved,fakeStarted:b.world.jobs.size,turns,actions,batches,problems,taskAudit,repeats,summaries:foregroundSummaries,modelCalls:foregroundCalls,
        background:[...background],scheduled,reviewIgnored,reviewProblems,reviewSkipped,reviewTurns,
        reviewCalls:modelCalls-foregroundCalls,reviewToolCalls:toolTotal()-foregroundTools,reviewSummaries:summaries-foregroundSummaries,
        reviewObligations:n("matter_obligations")-foregroundObligations,
        ...(options.audit ? {audit} : {}),follow,responded,confirmedFollowup,supplemented,ignored,intercepts,repaired,unhandled,rechecks,proactive,
        silent:turns.filter(t=>!actions.some(a=>a.turn===t.id)).length,
        toolCalls:foregroundTools,
        errors:db.get("select count(*) n from journal where kind='model_error'")!.n,
        todos:n("todos"),jobs:n("jobs"),cards:core.gate.open().length,obligations:foregroundObligations};
    } finally {raw.close();}
  } finally {b.dispose();}
}
