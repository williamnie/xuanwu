import type { Store } from "../db.ts";
import type { Core } from "../core.ts";
import type { ChatFact } from "./contracts.ts";
import { matterKey, linkMatter } from "./store.ts";
import { readableRequest } from "./supplement.ts";
import { redactSensitiveText } from "../../util/redact.ts";

/** 位置属于原件，责任和核对结论属于当时的事项版本。无语义证据时只安排核对，不推断每段都是任务。 */
export function noteParts(db:Store, id:string, rev:number, sourceId:number, f:ChatFact) {
  if (f.origin!=="other" || f.unavailable || !f.segments || f.segments.length<2) return;
  const listed = f.segments.filter(s=>/(?:^|\s)\d{1,2}[、：:.)）]/u.test(s.text)).length>=2 ||
    f.segments.some(s=>/^\s*(?:另外|另请|还有|同时|以及|并且)/u.test(s.text));
  for (const part of f.segments) {
    if (!part.text.trim() || part.text.startsWith("> 引用 ")) continue;
    linkMatter(db,id,{type:listed?"scope_point":"scope_note",entityId:String(sourceId),role:part.id,fromRev:rev});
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
