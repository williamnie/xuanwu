import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import type {SourceEventLine} from "../../../pi/inbox/sourceEvent.ts";
import {Core} from "../../core.ts";
import {FakeClock} from "../../clock.ts";
import type {Brain} from "../../model.ts";
import {modelSorter} from "../../packages/sorter.ts";
import {scanCommitments,nextCommitmentAt} from "../../perception/commitments/index.ts";
import {sealedChat} from "./sealed.ts";
import {attention,failures} from "./outcomes.ts";
import {tracer,watchSort,type TraceEvent} from "./trace.ts";

type Models = {main:Brain; helper:Brain};
export interface Progress {
  received:number; at:number; batches:number; tasks:number; jobs:number; grants:number;
  turns:number; errors:number; review:number; unfinished:number;
}
export interface FreshOptions {
  review?:boolean;
  // 只对外提供计数。调用方不得读取工作目录或给回合回填决策。
  progress?:(p:Progress)=>void;
  /** 本机排错用，逐条给出遮盖过的工具调用和报错。必须是同步的，返回值不用，坏了也不影响回放。 */
  trace?:(event:TraceEvent)=>void;
}

/** 从空库开始，唯一输入是按时间排序的已脱敏原件。本入口没有答案、目标或重试剧本参数。 */
export async function freshRun(events:readonly SourceEventLine[], models:Models, options:FreshOptions={}) {
  const fields=new Set(["id","type","text","chat","sender","is_self","occurred_at","hints","url","truncated","thread_key","reply_target","attachments"]);
  const indexes=new Map<string,number>();
  let last=0;
  for(const x of events){
    const at=Date.parse(x.occurred_at);
    if(!x.id || x.type!=="event" || indexes.has(x.id) || !Number.isFinite(at) || at<last ||
      Object.keys(x).some(k=>!fields.has(k))) throw Error("回放输入必须是唯一、按时序排列的原始事件");
    indexes.set(x.id,indexes.size+1);last=at;
  }
  if(!events.length || models.main===models.helper)throw Error("请分别指定主脑、分拣模型，并提供原件");
  const dir=mkdtempSync(join(tmpdir(),"fresh-"));
  const clock=new FakeClock(Date.parse(events[0].occurred_at));
  let core:Core|undefined;
  let chat:ReturnType<typeof sealedChat>|undefined;
  const trace=options.trace&&tracer(options.trace,id=>indexes.get(id)??0);
  let complete=false;
  try {
    const channel=chat=sealedChat(dir,clock);
    const modelErrors:string[]=[];
    const sorter=modelSorter(models.helper);
    const routes:{mail:number;ids:number[];to:string;work:number[];fallback:boolean}[]=[];
    const toId=(id:string)=>indexes.get(id)??0;
    let bad=0,received=0,review=0;
    const hub=core=new Core({dir,clock,brain:models.main,packages:channel.packages,simulated:true,timeZone:"Asia/Shanghai",
      entrance:{show:()=>false,presence:()=>"离线"},
      onModelError:()=>{modelErrors.push("main")},
      sorter:async(letters,desk,signal)=>{
        const asked=sorter(letters,desk,signal),ids=letters.map(l=>l.id);
        const answers=await (trace?watchSort(asked,signal,ids,trace.sorting(ids)):asked);
        for(const l of letters) {
          const a=answers.get(l.id);
          const originals=hub.store.all<{id:number;native_id:string}>(`select s.id,s.native_id from source_events s
            join source_inbox b on b.source_id=s.id where b.inbox_id=? and s.source='dingtalk' order by s.id`,l.id);
          routes.push({mail:l.id,ids:originals.map(o=>toId(o.native_id)),to:a?.to??"wake",
            work:originals.filter(o=>a?.work?.includes(o.id)).map(o=>toId(o.native_id)),fallback:!a});
        }
        return answers;
      }});
    trace?.attach(hub);
    const db=hub.store;
    const count=(q:string)=>Number(db.get("select count(*) n from "+q)?.n);
    const pending = new Map<string,{first:number;due:number}>();
    const progress=():Progress=>({received,at:clock.now(),batches:routes.length,tasks:count("todos"),jobs:count("jobs"),
      grants:count("grants"),turns:count("journal where kind='turn'"),errors:count("journal where kind='model_error' or kind='sort' and status='error'"),
      review,unfinished:count("inbox where state in ('new','taken','sorting','oversize')")});
    const settle=async()=>{
      hub.sorting.kick();
      hub.loop.kick();
      await hub.idle();
      const p=progress();
      trace?.pump();
      options.progress?.(p);
      if(p.errors>bad)bad=p.errors;
      if(modelErrors.length>=5||bad>10)throw Error("模型多次报错，停止推进");
      if(p.turns>events.length*6+16)throw Error("超过安全轮次上限");
    };
    const advance=async(until:number)=>{
      // 一次只取已到期的合批。上一批模型尚未作答时，不把后续原件灌进聊天记录。
      for(const [key,item] of [...pending].sort((a,b)=>a[1].due-b[1].due)){
        if(item.due>until) break;
        clock.set(item.due);channel.flush(key);pending.delete(key);
        await settle();
      }
    };
    for(const line of events) {
      const at=Date.parse(line.occurred_at);
      await advance(at);
      clock.set(at);received++;
      trace?.arrived(line);
      channel.emit(line);
      const key=line.chat.key,first=pending.get(key)?.first??at;
      pending.set(key,{first,due:Math.min(at+45000,first+180000)});
      if(hub.sorting.busy || hub.loop.busy) await settle();
    }
    await advance(Infinity);
    await settle();
    if(options.review) {
      clock.set(clock.now()+601_000);
      for(; (nextCommitmentAt(hub)??Infinity)<=clock.now();review++) {
        if(review>=events.length+1) throw Error("复查未收敛");
        scanCommitments(hub); await settle();
        if(hub.inbox.unfinished())break;
      }
    }
    const final=progress();
    const rows=db.all<{id:number;native_id:string;analysis:string;origin:string}>("select id,native_id,analysis,origin from source_events where source='dingtalk' and kind='chat' order by id");
    const sources=new Map(rows.map(x=>[x.id,toId(x.native_id)]));
    const tasks=db.all("select id,who,state,next_kind from todos order by id").map(t=>({
      task:Number(t.id),who:t.who,state:t.state,next:t.next_kind,
      ids:db.all(`select distinct e.source_id as id from matter_links l join matter_events e on l.matter_id=e.matter_id
        where l.entity_type='todo' and l.entity_id=? and l.role='owner' and e.status!='superseded' order by e.source_id`,String(t.id))
        .flatMap(s=>sources.get(s.id)??[]),
    }));
    const matters=db.all(`select o.request_id,o.segment_id,o.progress,o.due_at,m.next_at,m.state,lower(hex(o.matter_id)) mid
      from matter_obligations o join matters m on m.id=o.matter_id`).map(o=>({i:sources.get(o.request_id),segment:o.segment_id,
        state:o.state,progress:o.progress,planned:!!(o.next_at||o.due_at)}));
    const points=db.all("select entity_type,entity_id,role,from_rev from matter_links where entity_type in ('scope_point','scope_note','scope_ignored') and to_rev is null")
      .map(row=>({i:sources.get(Number(row.entity_id)),part:/^\d+$/.test(row.role)?Number(row.role):undefined,type:row.entity_type,rev:row.from_rev}));
    const jobs=db.all("select id,kind,todo,state from jobs order by id");
    const grants=db.all("select id,action,todo,state,held from grants order by id").map(g=>({...g,action:["dingtalk_send","job_code","change_skill"].includes(g.action)?g.action:"other"}));
    const tools=db.all(`select j.status name,r.status result,count(*) n from journal j left join tool_results r on j.id=r.call_id
      where j.kind='call' group by j.status,r.status`);
    const toolsDone=tools.map(t=>({name:hub.actions.has(t.name)||["save_todo","update_matter","look_history","job_research","job_code_look","schedule_review","check_action","draft_reply","ask_owner","tell_owner","tool_search"].includes(t.name)?t.name:"other",result:t.result,n:t.n}));
    complete=true;
    trace?.finish(true);
    return {...final,models:[models.main.model.id,models.helper.model.id], routes,tasks,jobs,grants,matters,points,
      sources:rows.map(r=>({i:toId(r.native_id),analysis:r.analysis,origin:r.origin})),tools:toolsDone,
      failures:failures(hub),attention:attention(hub),external:channel.activity.external,
      prevented:channel.activity.blocked,started:channel.activity.jobs,notices:count("conversation where how='proactive'"),
      sortFailures:count("journal where kind='sort' and status='error'"),held:count("inbox where state='oversize'"),
      ...(trace?{trace:trace.counts()}:{})};
  } finally {
    // 清理以前先写完。写不出来也不能盖住原来的错。
    if(!complete) try{trace?.finish(false);}catch{/* 原来的错更要紧。 */}
    try{core?.close();}finally{chat?.close();rmSync(dir,{recursive:true,force:true});}
  }
}
