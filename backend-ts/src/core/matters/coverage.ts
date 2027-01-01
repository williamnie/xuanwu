import { visibleHistory } from "../knowledge/visibility.ts";
import { environment } from "../packages/delivery/deploymentRead.ts";
import { digest } from "../knowledge/store.ts";
import type { Store } from "../db.ts";
import type { Core } from "../core.ts";
import type { ChatFact } from "./contracts.ts";
import { matterKey, linkMatter, recordFacts } from "./store.ts";
import { readableRequest } from "./supplement.ts";
import { redactSensitiveText } from "../../util/redact.ts";

/** 无编号时，只把明确的请求或验收目标升为阻止自动结单的核对项。 */
export function requestLine(raw:string,criteria:boolean) {
  const s=raw.trim().replace(/^@[^\s]+\s+/u,"").replace(/^(?:验收|通过)(?:标准|条件|要求|目标)?\s*[:：]\s*/u,"");
  if (/^(?:补充说明|背景|备注|截图|附件|示例|上次|上版|之前|我已|昨天|已完成|已处理|无需|不用|暂不|已经)/u.test(s)) return false;
  if (/^(?:请(?:你|您)?|麻烦(?:你|您)?|劳烦|烦请|帮(?:我|忙|我们)|需要你|希望你|务必|必须|要求|[Pp]lease\s+).+/u.test(s)) return true;
  if (/^(?:部署|发布|修复|调整|排查|核实|核对|检查|验证|新增|增加|添加|删除|移除|恢复|完善|接入|导出|提供|修改|补充)(?!完成|成功|记录|说明|日志|结果|时间|地址|情况|原因|详情|失败|过程|环境|方案|人员|文档|了).+/u.test(s)) return true;
  if (/(?:必须|应当|应该|不得|不应|需要|确保|要能|须(?:在|从|有|支持)|应(?:在|从|当|能|可|支持|显示|保持|达到|满足)|\b(?:should|must)\b)/iu.test(s)) return true;
  return criteria && /(?:一致|正确|正常|不变|同步|可用|完整|有效|小于|大于|最多|至少|以内|不超过|低于|高于|能够|不允许|显示|[<>≤≥])/u.test(s);
}

function required(f:ChatFact) {
  const parts=f.segments??[];
  const listed=parts.filter(p=>/(?:^|\s)\d{1,2}[、：:.)）]/u.test(p.text)).length>=2;
  const criteria=/(?:验收|通过)(?:标准|条件|要求|目标)?\s*[:：]/u.test(f.text.split(/\n> 引用 /)[0]);
  const requests=parts.filter(p=>requestLine(p.text,criteria)||possibleFault(p.text));
  const mandatory=new Set(requests.length>=2 ? requests.map(p=>p.id) : []);
  for(const p of parts) if (listed || /^\s*(?:另外|另请|还有|同时|以及|并且)/u.test(p.text)) mandatory.add(p.id);
  return mandatory;
}

/** 位置属于原件，责任和核对结论属于当时的事项版本。无语义证据时只安排核对，不推断每段都是任务。 */
export function noteParts(db:Store, id:string, rev:number, sourceId:number, f:ChatFact) {
  if (f.origin!=="other" || f.unavailable || !f.segments || f.segments.length<2) return;
  const points=required(f);
  for (const part of f.segments) {
    if (!part.text.trim() || part.text.trimStart().startsWith("> 引用 ") ||
      /^(?:谢谢|谢谢啦|辛苦了|好的|收到|感谢|多谢|OK)[。!！,，~～\s]*$/iu.test(part.text.trim())) continue;
    linkMatter(db,id,{type:points.has(part.id)?"scope_point":"scope_note",entityId:String(sourceId),role:part.id,fromRev:rev});
  }
}

/** 只检查责任是否登记，不能将登记、执行和验收混为一件事。 */
export const unchecked = `from matter_links l
  join source_events s on s.id=cast(l.entity_id as integer) and s.kind='chat' and s.origin='other'
  join matter_events e on e.matter_id=l.matter_id and e.source_id=s.id and e.status!='superseded'
  join matters m on m.id=l.matter_id and m.rev=l.from_rev and m.state='open'
  where l.entity_type in ('scope_point','scope_note') and l.to_rev is null and s.unavailable is null
    and not exists(select 1 from source_events newer where newer.source=s.source and newer.account_key=s.account_key
      and newer.kind=s.kind and newer.native_id=s.native_id and newer.id>s.id)
    and not exists(select 1 from matter_obligations o where o.matter_id=m.id and o.request_id=s.id and o.segment_id=l.role)
    and not exists(select 1 from matter_links a where a.matter_id=m.id and a.entity_type='scope_explained'
      and a.entity_id=l.entity_id and a.from_rev=m.rev and a.role=l.role and a.to_rev is null)`;

export function missingPart(db:Store,id:string,rev:number,source:number,part:string) {
  return !!db.get("select 1 "+unchecked+" and m.id=? and m.rev=? and s.id=? and l.role=?",matterKey(id),rev,source,part);
}

export function scopeLine(core:Core,id:string,source:number,rev:number,part:string,text:string) {
  const key=matterKey(id);
  if (!missingPart(core.store,id,rev,source,part) || !readableRequest(core,key)) return;
  const parts=core.store.get("select segments from source_parts where source_id=?",source)?.segments;
  const current=(parts?JSON.parse(parts) as [string,number,number][]:[]).find(([segment])=>segment===part);
  if(!current || current[1]<0 || current[2]>text.length || current[2]<=current[1]) return;
  const points=core.store.all(`select o.segment_id,o.deliverable,o.progress,t.id todo,t.title,t.state todo_state,
      (select group_concat('J'||j.id||' '||j.state) from jobs j where j.todo=t.id) jobs
    from matter_obligations o left join matter_links l on l.matter_id=o.matter_id and l.entity_type='obligation_todo'
      and l.role=o.id and l.from_rev=? and l.to_rev is null
    left join todos t on t.id=cast(l.entity_id as integer)
    where o.matter_id=? and o.request_id=? order by o.rowid limit 5`,rev,key,source);
  return {segmentId:part,rev,fragment:redactSensitiveText(text.slice(current[1],current[2])).slice(0,240),
    check:"核对本段是否有独立要求。已登记或已交付的只代表相应目标，不保证覆盖本段。",
    registered:points.map(p=>({segmentId:p.segment_id,goal:redactSensitiveText(p.deliverable).slice(0,90),progress:p.progress,
      ...(p.todo?{todo:"T"+p.todo,state:p.todo_state,title:redactSensitiveText(p.title).slice(0,80),jobs:p.jobs?.slice(0,100)}:{})}))};
}

/** 这些信号只能要求主脑再核实，不能证明有授权、已完成或需要向对方承诺。 */
export function possibleFault(text:string) {
  const line=text.replace(/https?:\/\/\S+/gi,"").split(/\n> 引用 /)[0];
  if (/(?:已经?|已)(?:确认)?(?:修复|解决|恢复正常|正常|无需再查)|(?:没有|没|无)问题|并非故障|不再复现/u.test(line)
      && !/(?:但|又|仍|还是|依旧|再次)/u.test(line)) return false;
  return /(?:没有(?:鼠标|进度|显示|更新|响应|效果|结果|弹窗|反应|生效|同步|变化|回放|加载|成功|按钮|记录|入口)|看不到|看不见|不显示|未显示|缺少|缺失|丢失|异常|故障|无法|失败|报错|错误|不一致|不一样|不明确|不正确|不对|错乱|混乱|跳过|跳到|跳成|卡住|没(?:有)?了|不更新|不连续|不完整|不能|没法|变成|直接(?:就|进|到|是|完成)|\b(?:missing|incorrect|stuck|broken|failed|error)\b)/iu.test(line);
}

export function faultParts(core:Core,f:ChatFact) {
  if (f.origin!=="other" || f.direction!=="incoming" || f.recipientKey!==f.accountKey || !f.actorKey ||
      f.actorKey.startsWith("name:") || f.unavailable || !f.segments || f.segments.length<2) return [];
  const packs=core.packages.filter(p=>p.id===f.source && p.matterAudience && p.matterText);
  if (packs.length!==1) return [];
  const audience=packs[0].matterAudience!(f.source,f.accountKey,f.nativeId);
  if (audience!=="direct" && audience!=="addressed") return [];
  const parts=f.segments.filter(s=>possibleFault(s.text));
  return parts.length>=2 ? parts : [];
}

export function fillMissingPositions(db:Store,sourceId:number,f:ChatFact) {
  if (f.unavailable || !f.segments?.length || !db.get("select 1 from source_parts where source_id=? and segments is null",sourceId) ||
      !db.get("select 1 from knowledge_sources where source_id=? and fingerprint=? and conflict=0",sourceId,digest(f.text))) return;
  // 有历史位置时绝不覆盖。只补旧版本已经存了引用、没有任何分句的空列。
  let offset=0;
  const parts: [string,number,number][]=[];
  for(const p of f.segments){
    const start=f.text.indexOf(p.text,offset);
    if (start<0 || !p.text.trim()) return;
    offset=start+p.text.length;
    parts.push([p.id,start,offset]);
  }
  db.run("update source_parts set segments=? where source_id=? and segments is null",JSON.stringify(parts),sourceId);
}

/** 即使第一轮没有调工具也保留可恢复的核对入口，不创建正式工作、审批或发信责任。 */
export function preserveFaults(core:Core,sourceId:number,f:ChatFact) {
  if(!faultParts(core,f).length) return;
  const db=core.store;
  if (!db.get(`select 1 from source_events s where s.id=? and s.analysis='pending' and s.unavailable is null
    and not exists (select 1 from source_events n where n.source=s.source and n.account_key=s.account_key
      and n.kind='chat' and n.native_id=s.native_id and n.id<>s.id)
    and not exists (select 1 from matter_events where source_id=s.id)`,sourceId)) return;
  const id="source:"+sourceId;
  recordFacts(db,[f],{matter:{id,goal:"核实同一来信中的不同问题"}});
  noteParts(db,id,1,sourceId,f);
  db.run(`update matters set next_ref='等待逐项核对原件' where id=?`,matterKey(id));
}

/** 复查只复用可核实的在办范围，不把它当作已交付。任务结束或内容缩减后仍需按结果核实。 */
export function sameOpenScope(core:Core,id:string,rev:number,source:number,f:ChatFact,segmentId:string,
  goal:string,scope:{environment?:string;project?:string;waitingForPeer?:boolean}) {
  const fragment=f.segments?.find(s=>s.id===segmentId)?.text;
  if(!fragment || scope.waitingForPeer) return;
  const clean=(s:string)=>s.normalize("NFKC").replace(/^\s*(?:\d+[.、:)]\s*)?(?:请你?|麻烦你?|帮我|帮忙)?/u,"").replace(/[\s。；;，,！!]/gu,"");
  const clause=clean(fragment);
  if(clause.length<4 || !clean(goal).includes(clause)) return;
  const mid=matterKey(id);
  const bound=core.store.all(`select o.id,o.deliverable,t.id tid,t.want,d.target_json
    from matter_obligations o join matter_links l on l.matter_id=o.matter_id and l.role=o.id
      and l.entity_type='obligation_todo' and l.from_rev=? and l.to_rev is null
    join matter_links b on b.matter_id=l.matter_id and b.entity_id=l.entity_id and b.from_rev=l.from_rev
      and b.entity_type='todo' and b.role='owner' and b.to_rev is null
    join todos t on t.id=cast(l.entity_id as integer) and t.state='open' and t.who='agent'
    left join matter_delivery_targets d on d.matter_id=o.matter_id and d.obligation_id=o.id
    where o.matter_id=? and o.request_id=? and o.segment_id is null and o.progress in ('pending','responded')
      and o.responsible_key=? and json_extract(o.beneficiary_key,'$.recipientKey')=? limit 2`,
    rev,mid,source,f.accountKey,f.actorKey);
  if(bound.length!==1 || !readableRequest(core,mid)) return;
  const [prior]=bound;
  const target=prior.target_json ? JSON.parse(prior.target_json) : {};
  const env=environment(fragment);
  if (scope.project && scope.project!==target.project || scope.environment && (environment(scope.environment)??scope.environment)!==target.environment ||
    env && target.environment && env!==target.environment || !visibleHistory(core,"todos",prior.tid)) return;
  const tasks=core.store.all("select task from jobs where todo=? and state in ('running','deferred')",prior.tid);
  const docs=[prior.deliverable,prior.want,...tasks.map(t=>t.task)];
  if(docs.some(s=>!s || !clean(s).includes(clause) || /暂不|未做|不含|不做|排除|不包括|不处理|仅做|仅处理|不要|不用|取消|先别|跳过|无需/u.test(s))) return;
  return "沿用登记过这个验收点的 T"+prior.tid+"，尚未据此验收或通知";
}
