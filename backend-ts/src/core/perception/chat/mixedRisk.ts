import type { Core } from "../../core.ts";
import type { Turn } from "../../turn.ts";
import type { Mail } from "../../inbox.ts";
import { visibleHistory, visibleMatter } from "../../knowledge/visibility.ts";
import { subjectVersion } from "../../subjects.ts";
import { readChat } from "../../matters/sources.ts";
import { redactSensitiveText } from "../../../util/redact.ts";

const channel="原件复核";
const prefix="mixed-check:";
const plain=(text:string)=>text.split(/\n> 引用 /)[0].slice(0,4000).trim();
const cancellation=/(?:不用|无需|不必|不需要|别再|先别|先不要|不要再)(?:再|继续)?(?:查|修|处理|做|跟进|改|切|弄|动|回|管)|撤销|取消了|先暂停|暂时搁置|停止处理/u;
const resolved=/(?:已(?:经)?|现在|目前|刚才|终于|现在又)(?:[\s都又也能可]*)(?:恢复正常|正常|解决|修好|修复|恢复了|没问题|好了|可以了|能用了)|问题解决了|(?:已经|已|刚)(?:切|改|换|调)回/u;
const stuck=/(?:失败|报错|打不开|进不去|没(?:有)?(?:再)?(?:动|进展|反应|结果|变化|响应)|不动|卡(?:住|在|着)|不行|没好|超时|没解决|无法(?:进入|使用|完成)|不工作|未恢复|未解决|不对劲)/u;
const repeated=/(?:仍(?:然|旧)?|依旧|还是|一直|再次|仍旧|照旧|还在|重试|复现|又试|再试)/u;
const future=/(?:等|待|到时|用完|测完|测试完|结束|完成后|完了|好了|稍后|回头|之后|一会儿?|再|晚点|后面|弄完|完事)/u;
const revert=/(?:切|改|换|调|转|设|还原|恢复)(?:置)?(?:回|回来|回去)|恢复(?:生产|正式|原来|原状|配置|环境|原配置)|(?:恢复|还原)(?:[了吧啊哈。！!\s]|$)/u;

/** 只将持续异常或“还要等我通知”的明确信号交给主脑复核，不能直接授权或判断交付。 */
export function mixedRisk(text:string):"fault"|"condition"|undefined {
  const raw=plain(text);
  if (!raw || /^(?:转发|分享|举例|例如|示例|假设|假如|如果|他(?:们)?说|她说|测试用例|文档里)/u.test(raw)) return;
  const last=raw.split(/[。!?！？；;\n]/).map(s=>s.trim()).filter(Boolean).at(-1)??"";
  if (cancellation.test(last) || resolved.test(last) && !/(?:但|可|不过|结果).*(?:仍|还是|又)/u.test(last)) return;
  const signal=/(?:我|我们|我这边|我测完|我用完).{0,24}(?:通知|喊|叫|告诉|联系|说一声|说一下|跟你说)|(?:收到|等到|等我|我给).{0,18}(?:通知|消息|信号|确认)/u;
  if (future.test(raw) && signal.test(raw) && revert.test(raw) && !cancellation.test(raw)) return "condition";
  if (stuck.test(raw) && (repeated.test(raw) || /(?:昨天|之前|刚才|上次|从).{0,48}(?:今天|现在).{0,10}(?:原样|一样|如此|没变)/u.test(raw))) return "fault";
}

const internal=(turn:Turn)=>turn.from==="self" && turn.mails.length===1 && turn.mails[0].who==="self" &&
  turn.mails[0].channel===channel && turn.mails[0].key?.startsWith(prefix);

export function mixedRiskTool(turn:Turn,name:string,input?:unknown,core?:Core) {
  if(!internal(turn))return;
  const args=input as Record<string,unknown>|null;
  if (name!=="update_matter" || !args || !Number.isSafeInteger(args.sourceId) || !["track","ignore","supplement"].includes(String(args.operation)))
    return "本轮只核对原件和安排复查，不能直接派工、发消息、切换环境或批准任何动作";
  if (args.operation==="track" && (!String(args.goal??"").trim() || typeof args.checkAt!=="string" || !args.checkAt.trim()))
    return "只记录后续核查，必须提供明确目标和将来的复查时间";
  if(core){
    const risk=evidence(core,turn.mails[0]).find(r=>r.id===args.sourceId);
    if(!risk)return "只核查本次仍可见、尚未处理的原件";
    if(risk.type==="condition" && args.operation==="track" && args.waitingForPeer!==true)
      return "等待对方通知必须注明 waitingForPeer=true，不能直接改回";
  }
}

type Risk = {id:number;type:"fault"|"condition";text:string;at:number;source:string;account_key:string;chat_key:string;actor_key:string};

function evidence(core:Core,mail:Mail):Risk[] {
  const db=core.store;
  if(!visibleHistory(core,"inbox",mail.id))return [];
  if(mail.who==="self" && db.get(`select 1 from journal where kind='stop' and text like '全停：%'
      and id>(select max(j.id) from journal j join source_inbox i on j.text='mixed-check:E'||i.source_id
        where j.kind='mark' and i.inbox_id=?)`,mail.id))return [];
  const all=db.all(`select s.*,p.reply_to from source_events s join source_inbox i on i.source_id=s.id
    left join source_parts p on p.source_id=s.id where i.inbox_id=? and s.kind='chat' and s.origin='other'
      and s.direction='incoming' and s.recipient_key=s.account_key and s.unavailable is null order by s.occurred_at,s.id limit 25`,mail.id);
  if(!all.length||all.length>24)return [];
  const first=all[0];
  if(all.some(r=>r.source!==first.source || r.account_key!==first.account_key || r.actor_key!==first.actor_key || r.chat_key!==first.chat_key))return [];
  const scoped=first.source+":"+subjectVersion([first.source,first.account_key]);
  if(mail.who==="other" && mail.sender!==first.source+":"+first.actor_key && mail.sender!==scoped+":"+first.actor_key)return [];
  const providers=core.packages.filter(p=>p.id===first.source && p.matterText && p.matterAudience);
  if(!first.actor_key || first.actor_key.startsWith("name:") || providers.length!==1)return [];
  const result:Risk[]=[];
  for(const row of all) {
    try {
      const audience=providers[0].matterAudience!(row.source,row.account_key,row.native_id);
      if(audience!=="direct" && audience!=="addressed")continue;
      const f=readChat(core,row),text=plain(f.text),type=mixedRisk(text);
      if(!type || f.unavailable || cleared(core,row,type))continue;
      result.push({id:row.id,type,text,at:row.occurred_at,source:row.source,account_key:row.account_key,chat_key:row.chat_key,actor_key:row.actor_key});
    } catch { /* 离线、失权或资料不完整时不能认领。 */ }
  }
  return result;
}

// 没有快捷回复引用时，只有单聊中紧接唯一一条原件的独立状态答复可以阻止额外核查。
// “已经修好乙的文案”带着另一个指代，不能用“已经修好”前缀把甲也消掉。
const standalone = /^(?:[嗯哦啊好啦，,。\s]*)(?:(?:刚刚?|现在|目前|这个|这边|问题|已经|已|都|终于|我|这次)){0,5}(?:恢复正常|恢复了原环境|恢复原配置|正常|解决|修好|修复|没问题|切回(?:原环境|生产|正式)?|改回(?:原环境|原配置)?|(?:不用|不必|无需|不需要|先别|先不要|不要再)(?:再|继续)?(?:查|修|处理|跟进|做|改|切回|管)|撤销|取消|先暂停)(?:了|啦|哈|哟|啊|哦)?[。！!,，\s]*$/u;

function alone(core:Core,r:Record<string,any>,later:number) {
  if(core.packages.find(p=>p.id===r.source)?.matterAudience?.(r.source,r.account_key,r.native_id)!=="direct")return false;
  return !core.store.get(`select 1 from source_inbox a join inbox i on i.id=a.inbox_id and i.who='other'
    join source_inbox b on b.inbox_id=i.id join source_events s on b.source_id=s.id
    where a.source_id=? and s.id<>? and s.id<>? and s.kind='chat' and s.origin='other'
      and s.unavailable is null and s.occurred_at<=? limit 1`,r.id,r.id,later,r.occurred_at);
}

function cleared(core:Core,r:Record<string,any>,type:"fault"|"condition") {
  const db=core.store;
  if(db.get(`select 1 from first_request_checks where source_id=? and stage='retry'`,r.id))return true;
  // 别人的同一话题、同人的别的项目、临时切换本身的完成都不是恢复条件。
  const later=db.all(`select s.*,p.reply_to from source_events s left join source_parts p on p.source_id=s.id
    where s.source=? and s.account_key=? and s.chat_key=? and s.kind='chat' and s.unavailable is null
    and (s.occurred_at>? or (s.occurred_at=? and s.id>?))
    and ((s.origin='other' and s.actor_key=?) or (s.origin='owner' and s.recipient_key=?))
    order by s.occurred_at,s.id limit 20`,r.source,r.account_key,r.chat_key,r.occurred_at,r.occurred_at,r.id,r.actor_key,r.actor_key);
  for(const [index,row] of later.entries()) {
    const f=readChat(core,row),x=plain(f.text),ref=f.replyTo;
    if(f.unavailable || mixedRisk(x) || /另(?:一|外)|别的|其他|其它/u.test(x))continue;
    if(ref) {
      if(ref.kind!=="chat" || ref.source!==r.source || ref.accountKey!==r.account_key ||
          ref.nativeId!==r.native_id || ref.revision!==r.revision)continue;
    } else if(index!==0 || f.occurredAt<=r.occurred_at || !standalone.test(x) || !alone(core,r,row.id)) continue;
    if(cancellation.test(x))return true;
    if(type==="fault" ? resolved.test(x) : /(?:已|已经|刚刚)(?:经)?(?:切|调|改|换)回|(?:已经)?恢复(?:了)?(?:原配置|原环境)/u.test(x))return true;
  }
  return !!db.get(`select 1 from matter_events e join matters m on e.matter_id=m.id
    where e.source_id=? and (m.state!='open' or e.status='superseded' or m.next_at is not null or exists(
      select 1 from matter_obligations o where o.matter_id=m.id and o.request_id=e.source_id
       and (o.due_at is not null or o.responsible_key=? or o.progress in ('notified','fulfilled','waived')))
    or (?='fault' and exists(select 1 from matter_links l where l.matter_id=m.id and l.role='owner' and l.to_rev is null
      and l.from_rev=m.rev and (l.entity_type='todo' and exists(select 1 from todos t where t.id=l.entity_id and t.state='open')
        or l.entity_type='job' and exists(select 1 from jobs j where j.id=l.entity_id and j.state in ('deferred','running'))))))`,
    r.id,r.actor_key,type);
}

function related(core:Core,f:Risk) {
  const rows=core.store.all<{mid:Buffer;req:number;goal:string;rev:number;oid:string}>(`select distinct m.id mid,m.rev,m.goal,o.request_id req,o.id oid
    from source_events s join matter_obligations o on o.request_id=s.id join matters m on m.id=o.matter_id
    join matter_events e on m.id=e.matter_id and e.source_id=s.id
    where s.source=? and s.account_key=? and s.chat_key=? and s.actor_key=? and s.origin='other' and s.kind='chat'
      and s.direction='incoming' and s.unavailable is null and s.occurred_at<=? and e.status!='superseded'
      and m.state='open' and o.progress in ('pending','responded','delivered')
    order by s.occurred_at desc,s.id desc limit 3`,f.source,f.account_key,f.chat_key,f.actor_key,f.at);
  return rows.filter(r=>visibleMatter(core,r.mid)).map(r=>({request:"E"+r.req,goal:redactSensitiveText(r.goal).slice(0,100),
    matterId:"matter:v1:"+Buffer.from(r.mid).toString("hex"),rev:r.rev,obligationId:r.oid}));
}

export function mixedRiskContext(core:Core,turn:Turn):string {
  if(!internal(turn))return "";
  const facts=evidence(core,turn.mails[0]);
  if(!facts.length)return "这批原件已处理或无法核实，请安静结束，不调用工具";
  return ["内部原件核对。只用 update_matter 记录同一问题的后续复查或明确依据，不向主人播报，不派工、不外发、不改环境。",
    "确认已有明确任务可用 supplement 关联。相同故障只留一项。需要复查时用 track，写 sourceId、goal、reason 和将来的 checkAt。确认撤销或确有解决依据才能 ignore。",
    "等待对方通知的用 waitingForPeer=true。临时设置已改好不代表可以恢复，通知没到不能提前切换。",
    "同一会话的在办候选，仅供核实，不能按同一人或时间相近认定同一件事："+JSON.stringify(related(core,facts.at(-1)!)),
    ...facts.map(f=>"│ "+JSON.stringify({原件:"E"+f.id,核对:f.type==="fault"?"异常是否仍未解除":"等待后续通知的条件",原话:redactSensitiveText(f.text).slice(0,400)}))].join("\n");
}

/** 首次判断沉默或误略过时，只再核实一次。持久化的是引用，不复制正文、不授予任何动作。 */
export function finishMixedRisks(core:Core,turn:Turn):void {
  if(turn.void||turn.job||turn.hand||turn.from!=="other"&&!internal(turn))return;
  const db=core.store;
  const groups=new Map<string,Map<number,Risk>>();
  for(const original of turn.mails) {
    const mail=db.get<Mail>("select * from inbox where id=? and state='done' and read_at is not null",original.id);
    if (!mail || mail.sender!==original.sender || mail.key!==original.key || mail.who!==turn.from || mail.channel!==original.channel)continue;
    const facts=evidence(core,mail);
    if(internal(turn)){
      // 再看时没有任何办理依据（包括工具参数错误）就留给正常的承诺复查；自己不再重发核对信。
      for(const f of facts){
        db.run("update source_events set analysis='pending' where id=? and analysis='ignored'",f.id);
        core.journal.add("mark",{text:"mixed-pending:E"+f.id,status:f.type,turn:turn.id});
      }
      continue;
    }
    for(const f of facts){
      if(db.get(`select 1 from source_inbox i join inbox m on m.id=i.inbox_id
         where i.source_id=? and m.who='self' and m.channel=? and m.key like 'mixed-check:%'`,f.id,channel))continue;
      const scope=JSON.stringify([f.source,f.account_key,f.chat_key,f.actor_key]);
      if(!groups.has(scope))groups.set(scope,new Map());
      groups.get(scope)!.set(f.id,f);
    }
  }
  for(const rows of groups.values()){
    const ordered=[...rows.values()].sort((a,b)=>a.at-b.at||a.id-b.id);
    // 同一轮同一人连续反馈只核查一次。不要把并行发件人的私聊塞到同一个上下文。
    for(let start=0;start<ordered.length;start+=8){
      const group=ordered.slice(start,start+8);
      const id=core.inbox.put({who:"self",name:"原件核对",channel,key:prefix+subjectVersion(group.map(f=>f.id)),
        body:"仅核对本批原件中的持续异常或等待条件。没有新的操作授权。"});
      if(!id)continue;
      for(const f of group){
        db.run("insert or ignore into source_inbox(source_id,inbox_id) values(?,?)",f.id,id);
        db.run("update source_events set analysis='pending' where id=? and analysis='ignored'",f.id);
        core.journal.add("mark",{text:"mixed-check:E"+f.id,status:f.type,turn:turn.id});
      }
    }
  }
}
