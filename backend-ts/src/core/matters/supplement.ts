import type { Core } from "../core.ts";
import { digest } from "../knowledge/store.ts";
import { visibleHistory, visibleMatter } from "../knowledge/visibility.ts";
import { environment } from "../packages/delivery/deploymentRead.ts";
import { releaseWords } from "../packages/delivery/releaseWords.ts";
import { subjectVersion } from "../subjects.ts";
import { Refused, type Turn } from "../turn.ts";
import type { ChatFact, Evidence, Obligation } from "./contracts.ts";
import { key } from "./decisions/evidence.ts";
import { loadMatter } from "./integration.ts";
import { ACK, agrees, DEFERRED } from "./ownerDeferral.ts";
import { readChat } from "./sources.ts";
import { linkMatter, matterKey, recordFacts } from "./store.ts";

interface Args {
  matterId?: string; obligationId?: string; rev?: number; reason: string; segmentId?: string;
}

const liveChat = `select s.*,p.segments,p.reply_to from source_events s left join source_parts p on p.source_id=s.id
  where s.kind='chat' and s.unavailable is null and not exists(select 1 from source_events n where n.source=s.source
    and n.account_key=s.account_key and n.kind='chat' and n.native_id=s.native_id and n.id>s.id)`;

/** 主人隐藏过的信，即使原渠道还在，也不能通过旧事项重新回读。 */
export function readableRequest(core: Core, mid: Buffer) {
  return visibleMatter(core,mid) && !core.store.get(`select 1 from matter_events e join source_inbox i on i.source_id=e.source_id
    join hidden_history h on h.kind='inbox' and h.entry=i.inbox_id where e.matter_id=? limit 1`,mid);
}

/** 只接受原当事人和主人在这个会话里的对话，转述、猜测的群内收件人和自动代发不能继承身份。 */
function person(f: ChatFact) {
  if (f.unavailable || !f.text.trim() || !f.actorKey || f.actorKey.startsWith("name:")) return;
  if (f.origin === "other" && f.direction === "incoming" && f.recipientKey === f.accountKey) return f.actorKey;
  if (f.origin === "owner" && f.direction === "outgoing" && f.recipientKey && !f.recipientKey.startsWith("name:")) return f.recipientKey;
}

function current(core: Core, turn: Turn, f: ChatFact, sourceId: number) {
  const db=core.store;
  if (turn.void || turn.hand || turn.job || !person(f)) return false;
  const row=db.get(liveChat+` and s.id=? and s.analysis='pending'
    and not exists(select 1 from matter_events e where e.source_id=s.id)`,sourceId);
  if (!row) return false;
  const actual=readChat(core,row);
  if (key(f)!==key(actual) || f.text!==actual.text || !person(actual) || f.actorKey!==actual.actorKey ||
      f.origin!==actual.origin || f.chatKey!==actual.chatKey || f.recipientKey!==actual.recipientKey || f.occurredAt!==actual.occurredAt)
    return false;
  return turn.mails.some(mail=>{
    if (mail.who!==turn.from || !db.get(`select 1 from source_inbox i join inbox m on i.inbox_id=m.id
      where i.source_id=? and m.id=? and m.state='taken' and m.who=? and m.channel=? and m.body=?
        and m.sender is ? and m.key is ?`,sourceId,mail.id,mail.who,mail.channel,mail.body,mail.sender??null,mail.key) ||
        !visibleHistory(core,"inbox",mail.id)) return false;
    if (mail.who==="self") return mail.channel==="承诺复查" && !!mail.key?.startsWith("commitments:") &&
      !!db.get("select 1 from commitment_checks where source_id=? and inbox_id=?",sourceId,mail.id);
    if (mail.who==="feed") return f.origin==="owner";
    if (mail.who!=="other" || !mail.sender) return false;
    const who=person(f);
    const prefix=f.source+":"+subjectVersion([f.source,f.accountKey]);
    return f.source==="inbox" ? mail.sender===who : mail.sender===f.source+":"+who || mail.sender===prefix+":"+who;
  });
}

/** 只沿实际引用追溯，不能用同名、同群或时间接近补齐缺失的中间一跳。 */
export function matchingQuote(core: Core, f: ChatFact, sourceId: number, mid: Buffer, rev: number,
  ob: Pick<Obligation,"request"|"id">, requestId: number): boolean | typeof ACK {
  if (!f.replyTo) return true;
  const db=core.store, seen=new Set<number>([sourceId]), peer=person(f);
  let cursor: ChatFact=f, childId=sourceId;
  for (let hop=0; hop<8; hop++) {
    const ref: Evidence | undefined=cursor.replyTo;
    if (!peer || !ref || ref.kind!=="chat" || ref.source!==f.source || ref.accountKey!==f.accountKey) return false;
    const row=db.get(liveChat+` and s.source=? and s.account_key=? and s.chat_key=? and s.native_id=? and s.revision=?`,
      f.source,f.accountKey,f.chatKey,ref.nativeId,ref.revision);
    if (!row || seen.has(row.id) || row.occurred_at>cursor.occurredAt ||
        row.occurred_at===cursor.occurredAt && row.id>=childId) return false;
    const parent=readChat(core,row);
    if (person(parent)!==peer || key(parent)!==key(ref) ||
        !db.get("select 1 from knowledge_sources where source_id=? and conflict=0 and fingerprint=?",row.id,digest(parent.text)) ||
        db.get("select 1 from hidden_history h join source_inbox i on h.entry=i.inbox_id where h.kind='inbox' and i.source_id=?",row.id)) return false;
    if (row.id===requestId) return key(ref)===key(ob.request) && (!ref.segmentId || ref.segmentId===ob.request.segmentId);
    if (db.get(`select 1 from matter_links where matter_id=? and entity_type='supplement' and entity_id=?
      and role=? and from_rev=? and to_rev is null`,mid,String(row.id),ob.id,rev)) return true;
    // 已核实是主人对这一项说“晚点再弄”的那句。只认对方直接对着它应一声，说了别的或隔着一层的都不接。
    if (db.get(`select 1 from matter_links where matter_id=? and entity_type='${DEFERRED}' and entity_id=? and role=? and from_rev=? and to_rev is null`,mid,String(row.id),ob.id,rev)) return hop===0 && f.origin==="other" && agrees(f.text) && ACK;
    // 中间问句可以是主人对原申请人的追问；已经进入另一项工作、另有委托或待定变更时不跨过去。
    if (!parent.replyTo || db.get("select 1 from matter_events where source_id=?",row.id) ||
        db.get("select 1 from first_request_checks where source_id=?",row.id) ||
        db.get("select 1 from matter_holds where source_id=?",row.id) ||
        /暂停|先别|取消|暂缓|收回|延后|改期|撤回|换分支|另一个分支|另一个项目|\b(?:stop|pause|cancel|reschedule)\b/i.test(parent.text.split(/\n> 引用 /)[0])) return false;
    seen.add(row.id);
    childId=row.id;
    cursor=parent;
  }
  return false;
}

/** 全文核对，不能选择一句看似无害的分句，把同一原件里后面的暂停或新增要求跳过去。 */
function noChange(f: ChatFact, ob: Obligation, original: ChatFact) {
  const text=f.text.split(/\n> 引用 /)[0].normalize("NFKC").trim();
  if (!text) return false;
  // 时间只写在已复现的事实里时仍属背景，不从“今天”二字推断改期。
  const plan=text.split(/[，。！,;；!\n]/).filter(part=>!/(?:刚才|已经|已复现|曾经|出现过|报错了|日志时间)/.test(part));
  if (plan.some(part=>/(?:今天|明天|后天|下周|晚点|稍后|待会|一会|\d{1,2}[:点时]\d{0,2})/u.test(part))) return false;
  if (/(?:我会|我来|我负责|答应|帮你|加一项|再来一个|再加一个|另起|分支.{0,15}(?:也上|也发|上到|上正式|改到|推到)|(?:继续|改|换|调整)[为成到])/u.test(text)) return false;
  if (/(?:先别|先不|不要|别再|等一等|等一下|等等|稍等|暂停|暂缓|停下|停一停|取消|撤销|撤回|终止|不用|恢复执行|继续办|继续发|改期|延后|推迟|提前|延期|改到|改为|改用|换成|变更|改成|重做|新增|追加|另一个|另外一|另开|再开发|再安排|再发|也要|一起发|再加|还要|再改|新版本|新分支|换分支|同意|批准|放行|核销|已处理|已解决|处理好了|完成了|验收通过|无需回复|\b(?:hold|pause|stop|cancel|resume|reschedule|postpone|delay|instead|also|another|approve|tomorrow)\b)/iu.test(text)) return false;
  if (/(?:请|麻烦|再|帮|顺便|需要|继续|现在|安排|记得).{0,30}(?:开发|适配|修|改|登记|验证|验收|调研|排查|查一下|发|回复|部署|上|加|推|做|处理|设置|申请|建|开通)|(?:部署|上线|发布|发版|合并|回滚|切换|升级|推送|加一下|再试一下|\b(?:deploy|release|rollback|switch|merge|please|could you|can you)\b)/iu.test(text)) return false;
  const target=ob.target?.environment ?? environment(ob.deliverable) ?? environment(original.text);
  const words=releaseWords(text), explicit=environment(text);
  if (explicit && explicit!==target) return false;
  if (words.blanket || words.bans.length || words.loose.length || words.unknown || words.bare ||
      [...words.mentioned,...words.wanted].some(e=>e!==target)) return false;
  const commits=text.match(/(?<![a-z0-9])[a-f0-9]{7,64}(?![a-z0-9])/ig) ?? [];
  return commits.every(sha=>ob.target?.commit?.toLowerCase().startsWith(sha.toLowerCase()));
}

/** 只把新材料接到已存在的责任，不创建任务、同意、交付证明或新的处理期限。 */
export function supplement(core:Core, turn:Turn, f:ChatFact, sourceId:number, args:Args):string {
  const id=args.matterId;
  if (!id || !args.rev || !args.reason.trim() ||
      ["goal","environment","project","checkAt","dueWords","waitingForPeer","independent"].some(k=>Object.hasOwn(args,k)))
    throw new Refused("补充材料要明确原事项和版本，改期或变更请单独处理");
  const db=core.store, mid=matterKey(id);
  return db.sqlite.transaction(()=>{
    const row=db.get("select * from matters where id=? and state='open' and rev=?",mid,args.rev!);
    const now=row ? undefined : db.get("select rev from matters where id=? and state='open'",mid);
    // 版本号只说给同一会话里的同一个人，别的事一律不透露。
    if (now && readableRequest(core,mid) && current(core,turn,f,sourceId) && db.get(`select 1 from matter_obligations where matter_id=?
      and json_extract(beneficiary_key,'$.source')=? and json_extract(beneficiary_key,'$.accountKey')=? and json_extract(beneficiary_key,'$.chatKey')=?
      and json_extract(beneficiary_key,'$.recipientKey')=?`,mid,f.source,f.accountKey,f.chatKey,person(f)??null))
      throw new Refused("这件事现在是第 "+now.rev+" 版，核对后用 rev="+now.rev+" 再补充");
    if (row && db.get("select 1 from matter_events where matter_id=? and source_id=?",mid,sourceId))
      throw new Refused("E"+sourceId+" 已经在这件事里，不用再补充，接着办就行");
    if (!row || !readableRequest(core,mid) || !current(core,turn,f,sourceId) || args.segmentId && !f.segments?.some(s=>s.id===args.segmentId && s.text.trim()))
      throw new Refused("请核实当前原件、原事项和版本");
    const snap=loadMatter(db,id);
    const choices=snap.obligations.filter(o=>!args.obligationId || o.id===args.obligationId);
    const ob=choices.length===1 ? choices[0] : undefined;
    if (!ob || !["pending","responded","delivered"].includes(ob.progress)) throw new Refused("请指定唯一且尚未结束的责任");
    const target=ob.beneficiary;
    const request=db.get(liveChat+` and s.id in (select o.request_id from matter_obligations o
        join matter_events e on e.matter_id=o.matter_id and e.source_id=o.request_id
        where o.matter_id=? and o.id=? and e.status='processed')`,mid,ob.id);
    const old=request && readChat(core,request);
    if (!old || key(old)!==key(ob.request) || target.source!==f.source || target.accountKey!==f.accountKey ||
        target.chatKey!==f.chatKey || target.recipientKey!==person(f) || person(old)!==target.recipientKey ||
        old.source!==f.source || old.accountKey!==f.accountKey || old.chatKey!==f.chatKey ||
        old.occurredAt>f.occurredAt || old.occurredAt===f.occurredAt && request.id>=sourceId)
      throw new Refused("补充消息与原请求的人、会话或时间对不上");
    const tie=matchingQuote(core,f,sourceId,mid,snap.rev,ob,request.id);
    if (!tie)
      throw new Refused("被引用的消息不属于这项任务，先核对关联");
    const last=snap.intents.at(-1);
    if (last && ["suggest","pause","withdraw"].includes(last.operation) || snap.decidedSeq!==snap.lastSeq ||
        snap.events.some(e=>e.status==="pending") || db.get("select 1 from matter_holds where matter_id=? or source_id=?",mid,sourceId)
        || !noChange(f,ob,old)) throw new Refused("有新的要求或待核对的变化，不能只登记补充材料");
    const active=db.get(`select 1 from matter_links l where l.matter_id=? and l.to_rev is null and l.from_rev=?
      and l.role='owner' and (
        (l.entity_type='todo' and exists(select 1 from todos t where t.id=cast(l.entity_id as integer) and t.state='open')
          and (?=1 or exists(select 1 from matter_links a where a.matter_id=l.matter_id and a.entity_type='obligation_todo'
            and a.entity_id=l.entity_id and a.role=? and a.from_rev=l.from_rev and a.to_rev is null)))
        or (?=1 and l.entity_type='job' and exists(select 1 from jobs j where j.id=cast(l.entity_id as integer) and j.state in ('running','deferred'))))`,
      mid,snap.rev,snap.obligations.length,ob.id,snap.obligations.length);
    const wasAssigned=db.get(`select 1 from matter_links where matter_id=? and entity_type in ('todo','job','issue')
      and role='owner' and to_rev is null and from_rev=? limit 1`,mid,snap.rev);
    if (!active && (wasAssigned || snap.obligations.length!==1 || row.next_at===null))
      throw new Refused("原任务没有仍在跟进的安排，先确认下一步");
    recordFacts(db,[f],{matter:{id,goal:row.goal}});
    linkMatter(db,id,{type:tie===ACK ? ACK : "supplement",entityId:String(sourceId),role:ob.id,fromRev:snap.rev});
    db.run("update matter_events set status='processed',segment_id=? where matter_id=? and source_id=?",args.segmentId??null,mid,sourceId);
    // 默认复查以 updated_at 为基准，补材料不能把它顺延一天。
    db.run("update matters set updated_at=?,decided_seq=last_seq where id=?",row.updated_at,mid);
    return "已补充原件 E"+sourceId+" 到 "+snap.matterId+"，保留原任务和复查时间"+(tie===ACK ? "。对方只是应了一声，待办不用改" : "");
  }).immediate();
}
