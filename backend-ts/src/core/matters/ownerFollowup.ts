import type { Core } from "../core.ts";
import { Refused, type Turn } from "../turn.ts";
import type { ChatFact } from "./contracts.ts";
import { loadMatter } from "./integration.ts";
import { advance, progress } from "./lifecycle.ts";
import { evidence, readChat } from "./sources.ts";
import { linkMatter, matterKey, recordFacts } from "./store.ts";
import { environment } from "../packages/delivery/deploymentRead.ts";
import { releaseWords } from "../packages/delivery/releaseWords.ts";

type Candidate = {
  mid: string; rev: number; oid: string; request: number; todo: number; subject: string;
  environment: string | null; project: string | null; incomplete?: boolean;
};
type Options = { sourceId?: number; independent?: boolean; goal?: string; environment?: string; project?: string;
  matterId?: string; obligationId?: string; waitingForPeer?: boolean; rev?: number; segmentId?: string };

/** 几个字的沿用答复本身不提供身份、授权或交付证据。带新要求、对象或并列承诺时不自动归到旧任务。 */
function acknowledgement(f: ChatFact) {
  const line = f.text.split(/\n> 引用 /)[0].trim().replace(/^@[^\s，,。]+[\s，,]*/u, "");
  if (/[?？]|另外|还有|顺便|再加|改成|换成|部署|上线|发布|分支|环境|不看|不用|别再/.test(line)) return;
  const match = line.match(/^(?:(.+)[，,。])?\s*(?:好的?|嗯嗯?|收到)?[，,\s]*(?:我(?:这边)?)?\s*(?:一会儿?|稍后|等下|晚点|马上|待会儿?)?\s*(?:我|先|来|再){0,2}(?:看(?:一?下|一?看)?|检查|核查|查|排查|核对|确认|处理)(?:一下|下)?(?:哈|吧|啊|呀|哦)?[！!。~～\s]*$/u);
  if (!match || match[1] && !/^(?:好的?|嗯嗯?|收到)$/.test(match[1]) &&
      (!f.replyTo || !/^(?:可能|不一定|应该|估计|也许|看起来)/.test(match[1]) || /我|新增|更改|修复|修改|调整|答应|解决|替换/.test(match[1]))) return;
  return line;
}

/** 只取同一账号、会话和当事人可见的当前版调查，不从同名联系人或别的环境借用待办。 */
function candidates(core: Core, f: ChatFact, sourceId: number) {
  const db = core.store;
  const rows = db.all<Candidate>(`select distinct lower(hex(m.id)) mid,m.rev,o.id oid,s.id request,t.id todo,o.deliverable subject,
      json_extract(d.target_json,'$.environment') environment,json_extract(d.target_json,'$.project') project
    from source_events s join matter_obligations o on s.id=o.request_id join matters m on m.id=o.matter_id
      join matter_events e on e.source_id=s.id and e.matter_id=m.id
      join matter_links l on l.matter_id=m.id and l.role='owner' and l.entity_type='todo' and l.to_rev is null and l.from_rev=m.rev
      join todos t on t.id=cast(l.entity_id as integer) and t.state='open' and t.who='agent'
      left join matter_delivery_targets d on d.matter_id=m.id and d.obligation_id=o.id
    where s.source=? and s.account_key=? and s.chat_key=? and s.actor_key=? and s.origin='other'
      and s.direction='incoming' and s.kind='chat' and s.unavailable is null and s.occurred_at<=?
      and m.state='open' and e.status!='superseded' and o.progress in ('pending','responded')
      and o.responsible_key=s.account_key and json_extract(o.beneficiary_key,'$.recipientKey')=s.actor_key
      and not exists(select 1 from source_events x where x.source=s.source and x.account_key=s.account_key
        and x.kind=s.kind and x.native_id=s.native_id and x.id>s.id)
      and (exists(select 1 from jobs j where j.todo=t.id and j.kind in ('research','code','code_look')
        and j.state in ('running','deferred'))
        or exists(select 1 from grants g join matter_links u on u.entity_type='turn' and u.entity_id=cast(json_extract(g.cause,'$.turn') as text)
          where g.todo=t.id and g.action='job_code' and g.kind in ('once','later') and g.state in ('card','counting','waiting')
            and g.held=0 and u.role='owner' and u.matter_id=m.id and u.from_rev=m.rev and u.to_rev is null))
      and (exists(select 1 from matter_links x where x.matter_id=m.id and x.entity_type='obligation_todo'
        and x.role=o.id and x.entity_id=l.entity_id and x.from_rev=m.rev and x.to_rev is null)
        or (select count(*) from matter_obligations k where k.matter_id=m.id)=1)
    order by s.id desc limit 33`,f.source,f.accountKey,f.chatKey,f.recipientKey,f.occurredAt);
  if (!rows.length) return [];
  if (rows.length>32) throw new Refused("同一会话的调查较多，请核对原件和责任编号");
  const direct = core.packages.find(p=>p.id===f.source)?.matterAudience?.(f.source,f.accountKey,f.nativeId)==="direct";
  if (!f.replyTo) {
    if (!direct || db.get("select 1 from source_offsets where source=? and account_key=? and object_key=? and gap is not null",
      f.source,f.accountKey,f.chatKey)) return [];
    // 没引用时只能是同一单聊中紧接该请求的答复。任何夹在中间的话都使这个依据失效。
    const previous = db.get(`select id from source_events where source=? and account_key=? and chat_key=? and kind='chat'
      and (occurred_at<? or (occurred_at=? and id<?)) order by occurred_at desc,id desc limit 1`,
      f.source,f.accountKey,f.chatKey,f.occurredAt,f.occurredAt,sourceId);
    return rows.filter(r=>r.request===previous?.id && available(core,r.request));
  }
  const visited = new Set<number>();
  let parent: ChatFact["replyTo"] = f.replyTo;
  const context: string[] = [];
  while (parent && visited.size<8) {
    if (parent.source!==f.source || parent.accountKey!==f.accountKey || parent.kind!=="chat") return [];
    const row = db.get(`select s.*,p.reply_to from source_events s left join source_parts p on p.source_id=s.id
      where s.source=? and s.account_key=? and s.native_id=? and s.kind='chat' order by s.id desc limit 1`,
      parent.source,parent.accountKey,parent.nativeId);
    if (!row || visited.has(row.id) || row.revision!==parent.revision || row.occurred_at>f.occurredAt || row.chat_key!==f.chatKey || row.unavailable) return [];
    const earlier = readChat(core,row);
    if (earlier.unavailable || !earlier.text.trim()) return [];
    if (earlier.origin==="owner" && earlier.actorKey===f.actorKey && earlier.direction==="outgoing") {
      // 可以沿双方交替的已核实引用追溯。群里未点名的人不能继承主人的前一轮授权和归属。
      if (!earlier.recipientKey && visited.size) return rows.filter(r=>available(core,r.request)).map(r=>({...r,incomplete:true}));
      if (earlier.recipientKey!==f.recipientKey) return [];
      visited.add(row.id);
      parent=earlier.replyTo;
      continue;
    }
    if (earlier.origin!=="other" || earlier.actorKey!==f.recipientKey || earlier.direction!=="incoming") return [];
    visited.add(row.id);
    const exact = rows.filter(r=>r.request===row.id);
    if (exact.length) return exact;
    context.push(earlier.text.split(/\n> 引用 /)[0]);
    parent=earlier.replyTo;
  }
  if (parent) return [];
  // 中间发言未引用前文时，必须能从补充本身定位，不能光靠“这个人也曾问过别的事”。
  const related = bySubject(rows,context.join(" "));
  return related.filter(r=>available(core,r.request));
}

function available(core: Core, id: number) {
  const row=core.store.get(`select s.* from source_events s where s.id=? and s.unavailable is null
    and not exists(select 1 from source_events n where n.source=s.source and n.account_key=s.account_key
      and n.kind=s.kind and n.native_id=s.native_id and n.id>s.id)`,id);
  if (!row) return false;
  const f=readChat(core,row);
  return !f.unavailable && !!f.text.trim();
}

// 只用来在已核实同一来源的候选中找明确出现的目标。没有唯一命中时交还主脑，不按相似度选第一项。
function bySubject(rows: Candidate[], text: string) {
  const words = (s:string) => s.toLowerCase().replace(/核查|核对|确认|排查|检查|复查|看看|处理|问题|异常|稍后|一下|一会|今天|情况|是否|继续|结果|原因|这个|那个|当前|我要|我来|无法|没有|不对|失败/g," ");
  const clean = words(text);
  return rows.filter(r=>[...words(r.subject).matchAll(/[a-z0-9_-]{3,}|(?=([\u4e00-\u9fff]{2}))/g)].some(m=>clean.includes(m[1]??m[0])));
}

function attach(core: Core, mid: string, rev: number, oid: string, sourceId: number, todo: number) {
  const db=core.store,id="matter:v1:"+mid;
  linkMatter(db,id,{type:"obligation_todo",entityId:String(todo),role:oid,fromRev:rev});
  linkMatter(db,id,{type:"owner_response",entityId:String(sourceId),role:oid,fromRev:rev});
}

export function continueOwner(core: Core,turn: Turn,sourceId: number,f: ChatFact,opts: Options, check?: number) {
  if (turn.from==="owner" || f.origin!=="owner" || f.direction!=="outgoing" || !f.recipientKey || f.unavailable ||
      opts.waitingForPeer || opts.independent || !["feed","other","self"].includes(turn.from)) return;
  if (turn.from==="other" && !core.store.get(`select 1 from source_inbox i join source_events s on s.id=i.source_id
    where i.inbox_id in (select value from json_each(?)) and s.origin='other' and s.direction='incoming'
      and s.unavailable is null and s.actor_key=? and s.source=? and s.account_key=? and s.chat_key=?`,
    JSON.stringify(turn.mails.map(m=>m.id)),f.recipientKey,f.source,f.accountKey,f.chatKey)) return;
  const line=acknowledgement(f);
  if (!line) return;
  const old = reusedTodo(core,turn,sourceId);
  if (old) return "已记录答复，沿用原待办 T"+old;
  if (core.store.get("select 1 from matter_events where source_id=?",sourceId)) return;
  let matches = candidates(core,f,sourceId);
  const target = opts.environment && environment(opts.environment);
  const mentioned = environment(opts.goal??"");
  if ((opts.environment && !target) || (mentioned && target && mentioned!==target) ||
      releaseWords(opts.goal??"").mentioned.size>1) return;
  const env = target || mentioned;
  matches=matches.filter(r=>(!env || r.environment===env) && (!opts.project || opts.project===r.project)
    && (!opts.matterId || r.mid===matterKey(opts.matterId).toString("hex")) && (!opts.obligationId || r.oid===opts.obligationId));
  if (!matches.length) return;
  const uncertain=matches.some(r=>r.incomplete) && !(opts.matterId && opts.obligationId);
  if (matches.length>1 || uncertain) {
    const specific=bySubject(matches,line+" "+(opts.goal??""));
    if (!uncertain && specific.length===1) matches=specific;
    else {
      (turn.unresolvedSources??=new Set()).add(sourceId);
      throw new Refused("待核对原任务，不能仅凭同人或未点名的引用猜归属。核实后用 respond、matterId 和 obligationId，确为新的请求才用 track 和 independent=true。候选 "+
        JSON.stringify(matches.slice(0,6).map(r=>({source:"E"+r.request,todo:"T"+r.todo,matterId:"matter:v1:"+r.mid,obligationId:r.oid,goal:r.subject}))));
    }
  }
  const r=matches[0],id="matter:v1:"+r.mid,db=core.store;
  if (opts.rev && opts.rev!==r.rev) throw new Refused("调查版本已变化，请重新核对");
  const snap=loadMatter(db,id),ob=snap.obligations.find(o=>o.id===r.oid)!;
  recordFacts(db,[f],{matter:{id,goal:snap.goal}});
  advance(db,id,ob,"responded",evidence(f,opts.segmentId));
  progress(db,id,sourceId,"主人已答应核查，继续跟进原任务",core.clock.now(),check);
  attach(core,r.mid,r.rev,r.oid,sourceId,r.todo);
  return "已记录事项 "+id+"，责任 "+r.oid+" 已应答，继续跟进原待办 T"+r.todo;
}

/** 重启后也能找回原答复。核实当前回合和两端原件，只读复用，不改待办内容或给派工新增授权。 */
export function reusedTodo(core: Core, turn: Turn, source?: number, todo?: number) {
  if (!["other","feed","self"].includes(turn.from) || turn.hand || turn.job || turn.void || !turn.mails.length) return;
  const rows=core.store.all(`select s.*,x.entity_id tid,m.rev,lower(hex(m.id)) mid,r.role oid,o.request_id,t.state as task_state
    from source_inbox i join source_events s on s.id=i.source_id join matter_links r on r.entity_id=cast(s.id as text)
    join matters m on m.id=r.matter_id join matter_obligations o on o.matter_id=m.id and o.id=r.role
    join matter_links x on x.matter_id=m.id and x.entity_type='obligation_todo' and x.role=o.id and x.from_rev=r.from_rev and x.to_rev is null
    join todos t on t.id=cast(x.entity_id as integer)
    join matter_links active on active.entity_type='todo' and active.role='owner' and active.matter_id=m.id
      and active.entity_id=x.entity_id and active.from_rev=m.rev and active.to_rev is null
    where r.to_rev is null and r.from_rev=m.rev and (
      (r.entity_type='owner_response' and s.origin='owner' and m.state='open') or
      (r.entity_type='request_followup' and s.origin='other' and m.state in ('open','paused')))
      and i.inbox_id in (select value from json_each(?)) and (? is null or s.id=?) and (? is null or t.id=?)`,
    JSON.stringify(turn.mails.map(m=>m.id)),source??null,source??null,todo??null,todo??null);
  if (!rows.length) return;
  if (source==null && todo==null && turn.trackedSources?.size) return;
  const row=rows[0];
  if (rows.length!==1 || row.task_state!=="open" || !available(core,row.id) || !available(core,row.request_id))
    throw new Refused("答复的原件或调查待办已变化，请重新核对");
  return Number(row.tid);
}
