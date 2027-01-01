import type {Core} from "../core.ts";
import type {Turn} from "../turn.ts";
import type {ProgressPatch} from "../followup/todos.ts";
import {parseLocal} from "../followup/time.ts";
import {visibleHistory,visibleMatter} from "../knowledge/visibility.ts";

/**
 * 主人从原聊天亲自跟进，只允许补记该项进展。须先经 respond 或 supplement 核实当前原件，
 * 不能只凭发件人、标题或模型提供的 T 号改变待办，更不能变更决定、期限或动作权限。
 */
export function replyProgress(core:Core,turn:Turn,id:number,patch:ProgressPatch & {sourceId?:number}) {
  if (turn.from!=="feed" || turn.void || turn.hand || turn.job || turn.mails.length!==1) return false;
  const mail=turn.mails[0],db=core.store;
  if (mail.who!=="feed" || !db.get(`select 1 from inbox where id=? and who='feed' and body=? and channel=?
    and key is ? and received_at=? and state='taken'`,mail.id,mail.body,mail.channel,mail.key,mail.received_at) ||
    !visibleHistory(core,"inbox",mail.id)) return false;
  const fields = new Set(["id","sourceId","known","next","next_at","next_step"]);
  if(Object.keys(patch).some(k=>!fields.has(k)) || !patch.known?.trim() ||
    patch.next && !["wait_for","check_at"].includes(patch.next) || patch.next_at===null) return false;
  const t=db.get(`select next_at,next_kind from todos where id=? and who='agent' and state='open'
    and by_owner=0 and session_task is null and watch_mode is null and next_kind!='ask_owner'`,id);
  if (!t) return false;
  if(patch.next_at) {
    const at=parseLocal(patch.next_at,core.todos.zone);
    if(!Number.isFinite(at)||at<=core.clock.now()||t.next_at!=null && at>t.next_at) return false;
  }
  if (t.next_kind==="do_now" && patch.next && !patch.next_at) return false;
  const links=db.all(`select l.matter_id mid,m.rev from matter_links l join matters m on m.id=l.matter_id
    where l.entity_type='todo' and l.entity_id=? and l.to_rev is null and l.role='owner'
    and m.rev=l.from_rev and m.state='open' limit 2`,String(id));
  if(links.length!==1||!visibleMatter(core,links[0].mid))return false;
  const {mid,rev}=links[0];
  const candidates=db.all(`select distinct s.id,s.source,s.native_id,s.account_key,o.id obligation from source_events s
    join source_inbox i on i.source_id=s.id join matter_events e on e.source_id=s.id
    join matter_obligations o on o.matter_id=e.matter_id join source_events r on r.id=o.request_id
    where i.inbox_id=? and s.origin='owner' and s.kind='chat' and s.direction='outgoing'
      and s.unavailable is null and s.source!='inbox' and s.recipient_key=r.actor_key and s.account_key=r.account_key
      and r.origin='other' and r.kind='chat' and r.source=s.source and r.chat_key=s.chat_key and r.unavailable is null
      and s.occurred_at>=r.occurred_at and e.matter_id=? and e.status='processed'
      and o.progress in ('pending','responded') and o.responsible_key=s.account_key
      and (exists(select 1 from json_each(o.evidence_refs) x where json_extract(x.value,'$.nativeId')=s.native_id
        and json_extract(x.value,'$.revision')=s.revision and json_extract(x.value,'$.source')=s.source
        and json_extract(x.value,'$.accountKey')=s.account_key and json_extract(x.value,'$.kind')='chat')
        or exists(select 1 from matter_links v where v.matter_id=o.matter_id and v.entity_type='supplement'
          and v.entity_id=cast(s.id as text) and v.role=o.id and v.to_rev is null and v.from_rev=?))
      and (exists(select 1 from matter_links t where t.matter_id=o.matter_id and t.entity_type='obligation_todo'
        and t.role=o.id and t.entity_id=? and t.from_rev=? and t.to_rev is null)
        or ((select count(*) from matter_links t where t.matter_id=o.matter_id and t.entity_type='todo'
          and t.role='owner' and t.from_rev=? and t.to_rev is null)=1
        and (select count(*) from matter_obligations v where v.matter_id=o.matter_id)=1))`,
    mail.id,mid,rev,String(id),rev,rev);
  const matches=candidates.filter(c=>patch.sourceId===undefined||c.id===patch.sourceId);
  if(matches.length!==1)return false;
  const r=matches[0];
  return core.packages.filter(p=>p.id===r.source && p.matterText).length===1;
}
