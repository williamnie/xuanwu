import type { Core } from "../core.ts";
import { Refused, type Turn } from "../turn.ts";
import { environment, releaseEnvironment } from "../packages/delivery/deploymentRead.ts";
import { releaseWords } from "../packages/delivery/releaseWords.ts";
import type { ChatFact } from "./contracts.ts";
import { readChat } from "./sources.ts";
import { linkMatter, matterKey, recordFacts } from "./store.ts";
import { reusedTodo } from "./ownerFollowup.ts";

type Request = {
  sourceId?:number; goal?:string; environment?:string; project?:string; rev?:number;
  matterId?:string; obligationId?:string; independent?:boolean; waitingForPeer?:boolean; segmentId?:string;
};
type Work = {
  mid:string; goal:string; rev:number; todo:number; oid:string; request:number;
  env:string; project?:string; at:number; raw:ChatFact; active:boolean; subject:string;
};

const plain=(text:string)=>text.split(/\n> 引用 /)[0].trim();
const target=(text:string)=>releaseEnvironment(text) ?? environment(text);
const commit=(s:string)=>s.match(/(?<![a-z0-9])[a-f\d]{7,64}(?![a-z0-9])/i)?.[0].toLowerCase();
const branch=(s:string)=>s.match(/(?:分支|\bbranch\b)\s*(?:为|名|是|[:：])?\s*[`"']?([\w./-]+)/i)?.[1]
  ?? s.match(/([\w./-]+)\s*(?:这个|这一|的)?分支/i)?.[1];
const project=(s:string)=>s.match(/(?:项目|\bproject\b)\s*[:：]?\s*[`"']?([\w./-]+)/i)?.[1]
  ?? s.match(/([\w./-]+)\s*项目/i)?.[1];
const known=(a?:string,b?:string)=>a && b && a!==b;

/** 只看往返中的已核对请求。不同来源、未指定任务、历史版本、普通聊天都不能借用旧卡。 */
function history(core:Core,f:ChatFact,source:number) {
  const list=core.store.all(`select s.*,p.reply_to,o.id oid,o.deliverable,lower(hex(m.id)) mid,m.goal,m.rev,
      json_extract(d.target_json,'$.environment') target,json_extract(d.target_json,'$.project') project,t.id todo,
      (m.state in ('open','paused') and o.progress in ('pending','responded') and t.state='open'
        and (exists(select 1 from grants g where g.todo=t.id and g.action='job_code' and g.kind in ('once','later')
          and g.state in ('card','counting','waiting','started'))
        or exists(select 1 from jobs j
          where j.todo=t.id and j.kind='code' and j.state in ('running','deferred')))) active
    from source_events s join matter_obligations o on o.request_id=s.id join matters m on m.id=o.matter_id
      join matter_events e on e.matter_id=m.id and e.source_id=s.id
      left join source_parts p on p.source_id=s.id left join matter_delivery_targets d on d.matter_id=m.id and d.obligation_id=o.id
      join matter_links l on l.matter_id=m.id and l.entity_type='todo' and l.role='owner' and l.to_rev is null and l.from_rev=m.rev
      join todos t on t.id=cast(l.entity_id as integer) and t.who='agent'
    where s.source=? and s.account_key=? and s.chat_key=? and s.actor_key=? and s.direction='incoming' and s.origin='other'
      and s.kind='chat' and s.unavailable is null and e.status!='superseded' and o.responsible_key=s.account_key
      and (s.occurred_at<? or (s.occurred_at=? and s.id<?))
      and not exists(select 1 from source_events x where x.source=s.source and x.account_key=s.account_key
        and x.native_id=s.native_id and x.kind='chat' and x.id>s.id)
      and (exists(select 1 from grants g where g.todo=t.id and g.action='job_code') or exists(select 1 from jobs j where j.todo=t.id and j.kind='code'))
      and (exists(select 1 from matter_links x where x.matter_id=m.id and x.entity_type='obligation_todo'
        and x.role=o.id and x.entity_id=l.entity_id and x.from_rev=m.rev and x.to_rev is null)
        or (select count(*) from matter_obligations k where k.matter_id=m.id)=1)
    order by s.occurred_at desc,s.id desc limit 33`,f.source,f.accountKey,f.chatKey,f.actorKey,f.occurredAt,f.occurredAt,source);
  if (list.length>32) throw new Refused("同一会话有多项工程任务，请核对这次指的是哪一个版本");
  const result:Work[]=[];
  for (const row of list) {
    const raw=readChat(core,row);
    if(raw.unavailable || !raw.text.trim()) continue;
    const env=row.target || target(plain(raw.text)) || target(row.deliverable);
    if (!env) continue;
    result.push({mid:row.mid,goal:row.goal,rev:row.rev,todo:row.todo,oid:row.oid,request:row.id,
      env,project:row.project,at:row.occurred_at,raw,active:!!row.active,subject:row.deliverable});
  }
  return result;
}

/** 没有平台引用时，只认私聊中的单次核验往返。中间插入其他要求、改版、缺页，不能自动沿用。 */
function confirmed(core:Core,w:Work,f:ChatFact,source:number,text:string) {
  const db=core.store;
  if (core.packages.find(p=>p.id===f.source)?.matterAudience?.(f.source,f.accountKey,f.nativeId)!=="direct"
      || !/没(?:有)?问题|验收通过|确认(?:了|通过)|核(?:实|对)过|看(?:过|了)|测(?:过|了|试通过)|\bok\b/i.test(text)
      || db.get("select 1 from source_offsets where source=? and account_key=? and object_key=? and gap is not null",f.source,f.accountKey,f.chatKey)) return false;
  const rows=db.all(`select s.*,p.reply_to from source_events s left join source_parts p on p.source_id=s.id
    where s.source=? and s.account_key=? and s.chat_key=? and s.kind='chat'
      and (s.occurred_at>? or (s.occurred_at=? and s.id>?)) and (s.occurred_at<? or (s.occurred_at=? and s.id<?))
    order by s.occurred_at,s.id limit 16`,f.source,f.accountKey,f.chatKey,w.at,w.at,w.request,f.occurredAt,f.occurredAt,source);
  if (rows.length>=16) return false;
  let owner=false, peer=false;
  for(const row of rows) {
    const msg=readChat(core,row), body=plain(msg.text);
    if (!body || msg.unavailable || /分支|项目|另外|还有|顺便|新版本|新需求|改成|换成|部署|上线|重新发|再发一版/.test(body) || commit(body)) return false;
    if (msg.origin==="owner" && msg.recipientKey===f.actorKey && msg.direction==="outgoing") {
      if (!/验|看|确认|核对|核实|测试|检查|过了/.test(body)) return false;
      owner=true;
    } else if (msg.origin==="other" && msg.actorKey===f.actorKey && msg.direction==="incoming") {
      // 同一对端在已有核验往返中单独说的致谢不改变范围。有实质内容的附言仍需重新判断。
      const short = body.replace(/(?:\[[\p{Script=Han}]{1,6}\]|[\p{Extended_Pictographic}\uFE0F\s，,。!！~～])+$/gu,"");
      if (peer && /^(?:太)?(?:辛苦了|谢谢(?:你)?|多谢|感谢)(?:[，,\s]*[\p{Script=Han}]{1,3}(?:哥|姐|老师|总))?$/u.test(short)) continue;
      // 对方在主人提出补验后要求等待，可能只说“等一下，前面的忘了”。
      // 等待只提供对话关系，既不能放行，也不能解除暂停。
      const wait = body.replace(/[，,。！!\s]+/gu,"").replace(/[呀啊哈哦啦～~]+$/u,"");
      const pause = /^(?:请|麻烦)?(?:稍等|等)(?:一?[下会]儿?|等)?/u.exec(wait);
      const tail = pause && wait.slice(pause[0].length).replace(/^[哈啊]+/u,"");
      const verify = !!tail && tail.length<=28 && /(?:看|验|测试|检查|确认|核对|忘(?:记)?了?)/u.test(tail)
        && !/改|换|修|加|做|删|取消|不用|不要|重新|先别|发个|另|顺便|失败|还没好|不行/u.test(tail);
      if (!owner || !pause || (tail && !verify)) return false;
      peer=true;
    } else return false;
  }
  return owner && peer;
}

export function continueRelease(core:Core,turn:Turn,id:number,f:ChatFact,opts:Request) {
  if (f.origin!=="other" || f.direction!=="incoming" || !f.actorKey || f.actorKey.startsWith("name:") ||
      !["other","self"].includes(turn.from) || f.unavailable || opts.waitingForPeer || opts.independent) return;
  const text=plain(f.text), env=target(text);
  if (!env || !/(?:上|发布|部署|发到|发版|deploy|release)/i.test(text) ||
      /[?？]|别|先不|不要|暂缓|暂停|不用|失败|不通过|还没|没看|未验|改成|换成|另外|另一个|还有|顺便/.test(text) ||
      releaseWords(text).goals.size>1) return;
  const repeated=reusedTodo(core,turn,id);
  if (repeated) return "已记录确认，沿用原待办 T"+repeated+"，批准和暂停状态不变";
  if (core.store.get("select 1 from matter_events where source_id=?",id)) return;
  const work=history(core,f,id), own=work.filter(r=>r.active && r.env===env);
  if (!own.length) return;
  const sha=commit(text), ref=branch(text), name=project(text) ?? opts.project;
  const matches=own.filter(r=>{
    const words=plain(r.raw.text), before=commit(words);
    if (known(ref,branch(words)) || known(name,r.project ?? project(words)) || known(sha,before)) return false;
    if (f.replyTo && (f.replyTo.nativeId!==r.raw.nativeId || f.replyTo.source!==f.source ||
        f.replyTo.accountKey!==f.accountKey || f.replyTo.kind!=="chat" || f.replyTo.revision!==r.raw.revision)) return false;
    if (ref && !branch(words) || sha && !before || name && !r.project && !project(words)) return false;
    return true;
  });
  if (!matches.length) return;
  const keyed=opts.matterId && opts.obligationId ? matches.filter(r=>r.mid===matterKey(opts.matterId!).toString("hex") && opts.obligationId===r.oid) : undefined;
  const selected=keyed || matches, first=selected[0];
  const concrete=!!(keyed || f.replyTo || sha);
  // 新的一轮先做测试、后来再发正式，不能回到上一轮同人同环境的任务。
  if (!concrete && work[0].env!==env && work[0].at>=matches[0].at &&
      env==="prod" && ["dev","test","stage","uat","qa"].includes(work[0].env)) return;
  if (selected.length!==1 || !concrete && !confirmed(core,first,f,id,text) ||
      opts.rev && opts.rev!==first.rev || opts.environment && environment(opts.environment)!==env) {
    (turn.unresolvedSources ??=new Set()).add(id);
    throw new Refused("发布目标还没唯一对应，先别重复派工。核实后用原件编号、matterId 和 obligationId 继续原任务，确为新要求用 independent=true。候选 "+
      JSON.stringify(matches.slice(0,6).map(r=>({source:"E"+r.request,todo:"T"+r.todo,matterId:"matter:v1:"+r.mid,obligationId:r.oid,goal:r.subject}))));
  }
  const mid="matter:v1:"+first.mid,db=core.store;
  recordFacts(db,[f],{matter:{id:mid,goal:first.goal}});
  db.run("update matter_events set status='processed' where matter_id=? and source_id=? and status='pending'",matterKey(mid),id);
  db.run(`update matters set decided_seq=coalesce((select min(seq)-1 from matter_events where matter_id=?
    and status='pending'),last_seq) where id=?`,matterKey(mid),matterKey(mid));
  linkMatter(db,mid,{type:"obligation_todo",entityId:String(first.todo),role:first.oid,fromRev:first.rev});
  linkMatter(db,mid,{type:"request_followup",entityId:String(id),role:first.oid,fromRev:first.rev});
  return "已记录确认，沿用原待办 T"+first.todo+"，没有批准、恢复或重新派工";
}
