import type { Core } from "../core.ts";
import type { Mail } from "../inbox.ts";
import { visibleHistory, visibleMatter } from "../knowledge/visibility.ts";
import { answerContext, hasBoardQuestion } from "../ownerDecision.ts";
import { subjectVersion } from "../subjects.ts";
import { mixedRisk } from "../perception/chat/mixedRisk.ts";
import { Refused, type Turn } from "../turn.ts";
import type { ChatFact } from "./contracts.ts";
import { readChat } from "./sources.ts";

export interface AnsweredQuestion { todo:number; questionRev:number; requestId:number }
interface Input { sourceId:number; matterId:string; rev:number; obligationId:string; answeredQuestion:AnsweredQuestion }
const simple=(text:string)=>text.split(/\n> 引用 /)[0].trim();
const communication=/(?:讲解|宣讲|介绍|演示|先讲|再讲|讲一下|听.{0,6}讲|开个?会|会议|语音|聊(?:聊|一下|一?会|下)?|沟通|讨论|通话|电话|连线|对齐|同步一下|视频会)/u;
export const protectedAction=/(?:提现|银行卡|信用卡|代发|私信|邮件|验证码|开通|签名|口令|密保|打款|收款|金额|积分|额度|预算|消费|账单|转让|录制|签约|转交|发一版|批准|同意执行|允许|授权|权限|账户|账号|密码|密钥|登录|管理员|身份|支付|退款|付钱|付款|充值|下单|转账|扣费|买入|报销|金钱|资金|合同|报价|签字|签署|推送|部署|发布|上线|正式|生产|环境|发版|外发|发信|邀请|合并|删除|删库|执行|重启|回滚|操作|\b(?:approve|auth|access|permission|purchase|payment|merge|release|prod|dev|deploy|push|admin|owner)\b)/iu;
const narrow=(s:string)=>simple(s).replace(/[\s，,、。！!~～]/gu,"");
/** 句末的语气词和表情不改变意思。“吗”“呢”是在问，不能去掉。 */
const settled=(s:string)=>narrow(s).replace(/(?:[哈呀啊哦啦喽咯]|\p{Extended_Pictographic}|\uFE0F)+$/u,"");
const now= /^(?:好(?:的)?|可以|那就|就)?(?:现在|马上|这会儿|咱们|我们|开始|先|直接|来){0,3}(?:开个?会|开会聊|语音(?:通话)?|连线|打电话|通话|聊(?:聊|一下|一会儿?|下)?|沟通(?:一下)?|讨论(?:一下)?)(?:吧|哈|了|呀|啊)?$/u;
const other= /^(?:等会儿?|一会儿?|等下|待会儿?|稍等|稍后|晚点|改天|不急|暂不|先不|之后|推迟|先忙|继续修|先修|先处理|先解决|先排查|先改|继续处理|先改完|先把)(?:手头的?|当前的?|现有的?)?(?:问题|故障|[Bb][Uu][Gg]|工作|缺陷|任务|手头|事情|开会|聊|沟通|通话|语音)?(?:完|好|修完|忙完)?(?:再聊|再说|再开会|再沟通)?(?:吧)?$/u;
const written=/^(?:用|发|直接|选|先)?(?:文字|打字|文字版|文字消息)(?:沟通|说明|讨论|讲解|介绍|聊)?(?:就好|就行|吧|即可|好了)?$/u;
const workOrder=/(?:修(?:复|好|完|下|一下)?|处理|排查|解决|改(?:完|好|一下)?)(?:[\p{Script=Han}]{0,12})?(?:问题|故障|缺陷|[Bb][Uu][Gg])/u;
/** 应下来，再去拿通话要用的东西，就是答应现在语音。只说找设备、找文件的不算。 */
const headset=/^(?:行|好的?|可以|ok)(?:的|啊|呀)?(?:那)?(?:等|让)?(?:我)(?:先)?(?:去)?(?:找|拿|戴|连|接|插)(?:一?下|一?个|上|好)?(?:耳机|耳麦|麦克风)(?:就来|马上来)?$/iu;
function option(raw:string) {
  const s=narrow(raw);
  if(written.test(s))return "written";
  if(now.test(s))return "sync";
  if(other.test(s))return "defer";
  if(s.length>40||/[?？否不]|取消|拒绝|改为|进行操作|请示|先别|另行/u.test(s))return;
  const talk=s.search(communication),work=s.search(workOrder);
  if(talk>=0&&work>=0&&talk!==work)return talk<work?"sync":"defer";
  if(talk>=0 && /^(?:晚点|稍后|待会儿?|明天|一会儿?|等会儿?|过会儿?)/u.test(s))return "defer";
  if(talk>=0 && /^(?:现在|马上|先|直接|立即|开始|听)/u.test(s))return "sync";
}
function clearChoice(content:string,choices:string[],reply:string) {
  const kinds=choices.map(option);
  if(!communication.test(content)||kinds.length!==2 || !kinds[0] || !kinds[1] || kinds[0]===kinds[1])return false;
  return kinds.includes(written.test(settled(reply))?"written":"sync");
}

const readSql=`select s.*,p.reply_to from source_events s left join source_parts p on p.source_id=s.id
  where s.kind='chat' and s.unavailable is null and not exists(select 1 from source_events n
    where n.source=s.source and n.account_key=s.account_key and n.kind=s.kind and n.native_id=s.native_id and n.id>s.id) and `;
type Row=Record<string,any>;
interface Prompt extends ParametersForQuestion {
  mid: Buffer; mrev: number; oid: string; request_id: number; original_id: number;
  title: string; want: string;
}
type ParametersForQuestion = Parameters<typeof answerContext>[1];
function read(core:Core,r:Row|undefined):ChatFact|undefined {
  if(!r || !r.chat_key || !r.actor_key || r.actor_key.startsWith("name:"))return;
  const packs=core.packages.filter(p=>p.id===r.source && p.matterText && p.matterAudience);
  if(packs.length!==1 || packs[0].matterAudience!(r.source,r.account_key,r.native_id)!=="direct")return;
  const msg=readChat(core,r);
  return !msg.unavailable && msg.text.trim() ? msg : undefined;
}

/** 收起沟通问题不代表替主人点了选项。无指向的“好”“来吧”、疑问、另一件事都不能作为证据。 */
function directReply(core:Core,req:ChatFact,reply:ChatFact,sourceId:number) {
  if(req.origin!=="other" || req.direction!=="incoming" || req.recipientKey!==req.accountKey ||
    reply.origin!=="owner" || reply.direction!=="outgoing" || req.source!==reply.source ||
    req.accountKey!==reply.accountKey || req.chatKey!==reply.chatKey || req.actorKey!==reply.recipientKey ||
    reply.occurredAt<=req.occurredAt || reply.actorKey===req.actorKey) return false;
  const db=core.store;
  if(db.get("select 1 from source_offsets where source=? and account_key=? and object_key=? and gap is not null",
    req.source,req.accountKey,req.chatKey))return false;
  const q=reply.replyTo;
  if(q && (q.kind!=="chat"||q.nativeId!==req.nativeId||q.source!==req.source||q.accountKey!==req.accountKey||q.revision!==req.revision))return false;
  if(db.get(`select 1 from source_events where source=? and account_key=? and chat_key=? and kind='chat'
    and (occurred_at>? or (occurred_at=? and id>?))`,req.source,req.accountKey,req.chatKey,reply.occurredAt,reply.occurredAt,sourceId)) return false;
  const between=db.all(readSql+`s.source=? and s.account_key=? and s.chat_key=? and s.occurred_at>?
    and s.occurred_at<? order by s.occurred_at limit 9`,req.source,req.accountKey,req.chatKey,req.occurredAt,reply.occurredAt);
  if(between.length>8)return false;
  let prepared=false, symptom=false;
  for(const row of between) {
    const f=read(core,row);
    if(!f || protectedAction.test(f.text) || /[?？]/.test(simple(f.text)))return false;
    if(f.origin==="other" && f.actorKey===req.actorKey && f.direction==="incoming" && f.recipientKey===req.accountKey){
      // 这里只判定对方是否单纯补述现象。原件本身仍留给故障复查，既不挂到沟通决定上也不改分析状态。
      const line=simple(f.text);
      if (/请|帮|麻烦|需要|要求|希望|取消|另[外一]|顺便|别|不要|不用|改成|暂停|处理下|先修|再发|等一下/u.test(line))return false;
      // 只认引用的是更早、同一对端的本人私聊问句。简短答复不提供本题的选择证据。
      const quote=f.replyTo;
      if(quote?.kind==="chat" && quote.source===req.source && quote.accountKey===req.accountKey &&
        /^(?:并没有|没有|是的?|不是|有的?|对|不对|没有了)$/u.test(narrow(line))) {
        const previous=read(core,db.get(readSql+`s.source=? and s.account_key=? and s.chat_key=? and s.native_id=?
          and s.revision=? and s.occurred_at<?`,req.source,req.accountKey,req.chatKey,quote.nativeId,quote.revision,req.occurredAt));
        if(previous?.origin==="owner" && previous.direction==="outgoing" && previous.actorKey===reply.actorKey &&
          previous.recipientKey===req.actorKey && !protectedAction.test(previous.text) && /[?？]|[么吗呢]$/.test(simple(previous.text)))continue;
      }
      const continuing=symptom && /^(?:但|不过)?(?:现在|今天|刚才)?(?:再看|过来|试了)?(?:还是|依然|仍是?|仍然是?|还是和之前)(?:同一(?:个|样)|一样|原来|之前)(?:的)?(?:状态|情况|结果|样子)?[。！!]*$/u.test(narrow(line));
      if(!continuing && mixedRisk(line)!=="fault")return false;
      symptom=true;
      continue;
    }
    if(f.origin!=="owner" || f.direction!=="outgoing" || f.actorKey!==reply.actorKey ||
      f.recipientKey!==req.actorKey)return false;
    if (!/^(?:行|好的?)?(?:等我|我|让我|我这边)?(?:先)?(?:准备|找|调试|连|接|收拾)(?:一下|下|好|个)[\p{Script=Han}]{0,6}$/u.test(narrow(f.text)))return false;
    prepared=true;
  }
  const text=settled(reply.text);
  return written.test(text) || now.test(text) || headset.test(text) || !!(q || prepared) && /^(?:可以了?|好的?|行|ok{1,3})(?:现在|那就)?(?:来吧|开始吧|来|开始)$/iu.test(text);
}

function answers(core:Core,turn:Turn) {
  if(turn.job||turn.hand||turn.void||!["feed","other"].includes(turn.from))return [];
  const db=core.store, out:Input[]=[];
  for(const mail of turn.mails) {
    const saved=db.get<Mail>("select * from inbox where id=?",mail.id);
    if(!saved || saved.who!==turn.from || saved.who!==mail.who || saved.sender!==mail.sender || saved.body!==mail.body ||
      saved.key!==mail.key || saved.channel!==mail.channel || !visibleHistory(core,"inbox",mail.id))continue;
    const originals=db.all(readSql+`s.origin='owner' and s.direction='outgoing' and s.id in
      (select source_id from source_inbox where inbox_id=?) order by s.id desc limit 16`,mail.id);
    for(const r of originals) {
      const reply=read(core,r);
      if(!reply?.recipientKey || reply.occurredAt>core.clock.now() || reply.recipientKey.startsWith("name:") || protectedAction.test(simple(reply.text)))continue;
      const pref=reply.source+":"+subjectVersion([reply.source,reply.accountKey]);
      const sender=reply.source+":"+reply.recipientKey, scoped=pref+":"+reply.recipientKey;
      if(mail.who==="other" && mail.sender!==sender && mail.sender!==scoped)continue;
      const rows=db.all<Prompt>(`select distinct t.*,o.id oid,m.id mid,m.rev mrev,s.id request_id,i.id original_id
        from todos t join matter_links l on l.entity_type='todo' and l.entity_id=cast(t.id as text)
        join matters m on m.id=l.matter_id join matter_obligations o on o.matter_id=m.id
        join source_events s on s.id=o.request_id join source_inbox b on b.source_id=s.id
        join inbox i on i.id=b.inbox_id and i.who='other' and i.sender in (?,?)
        join journal j on j.kind='mark' and j.text='request:T'||t.id and j.status=cast(i.id as text)
        where s.source=? and s.account_key=? and s.chat_key=? and s.actor_key=? and s.origin='other'
        and m.state='open' and l.role='owner' and l.from_rev=m.rev and l.to_rev is null
        and t.state='open' and t.next_kind='ask_owner' and t.who='agent' and t.by_owner=0 and t.session_task is null
        and t.watch_mode is null and t.owner_step is null and o.progress in ('pending','responded')
        and o.responsible_key=s.account_key and s.kind='chat' and s.unavailable is null
        and exists(select 1 from matter_events e where e.matter_id=m.id and e.source_id=s.id and e.status!='superseded')
        and ((select count(*) from matter_obligations where matter_id=m.id)=1 or exists(
          select 1 from matter_links link where link.matter_id=m.id and link.from_rev=m.rev and link.to_rev is null
            and link.entity_type='obligation_todo' and link.entity_id=l.entity_id and link.role=o.id))
        order by t.id limit 3`, sender,scoped,reply.source,reply.accountKey,reply.chatKey,reply.recipientKey);
      if(rows.length!==1) continue;
      const row=rows[0];
      if(!visibleHistory(core,"inbox",row.original_id)||!visibleHistory(core,"todos",row.id)||!visibleMatter(core,row.mid)||
          hasBoardQuestion(core,row.id)||row.want!=="主人挑好以后照着办完："+row.title ||
          db.get("select 1 from jobs where todo=? union all select 1 from grants where todo=?",row.id,row.id))continue;
      if(!row.next_text || !answerContext(core,row))continue;
      const req=read(core,db.get(readSql+"s.id=?",row.request_id));
      const choices=JSON.parse(row.question_choices) as string[];
      if(!req || !communication.test(simple(req.text)) || !clearChoice(row.next_text,choices,reply.text) ||
          protectedAction.test([req.text,row.title,row.want,row.next_text,...choices].join(" ")) ||
          !directReply(core,req,reply,r.id))continue;
      out.push({sourceId:r.id,matterId:"matter:v1:"+Buffer.from(row.mid).toString("hex"),rev:row.mrev,
        obligationId:row.oid,answeredQuestion:{todo:row.id,questionRev:row.question_rev,requestId:row.request_id}});
    }
  }
  return out;
}

export function answeredQuestionHints(core:Core,turn:Turn):string[] {
  try {
    const list=answers(core,turn);
    if(list.length!==1)return [];
    return ["主人可能已在原单聊答复普通沟通问题。核实后可用 update_matter 的 respond 并带上以下编号，仅收起该问卡。别的请求照常跟进，这不授权任何操作。","│ "+JSON.stringify(list[0])];
  } catch {return [];}
}

/** 主脑记回应时漏带了问题编号。程序自己核对得出唯一一道、且正是这一条原件和这一项责任的，才补上。 */
export function missedQuestion(core:Core,turn:Turn,args:Partial<Input>):AnsweredQuestion|undefined {
  try {
    const list=answers(core,turn),one=list[0];
    if(list.length===1 && one.sourceId===args.sourceId && one.matterId===args.matterId && one.obligationId===args.obligationId &&
      (args.rev===undefined || one.rev===args.rev))return one.answeredQuestion;
  } catch { /* 核对不出来就照常只记回应，问题留着。 */ }
}

/** 和 respond 同一事务。只收起这一版问题，不生成主人消息、选择指令或授权，不改业务结论。 */
export function retireAnsweredQuestion(core:Core,turn:Turn,args:Input):void {
  const stale=()=>new Refused("没有核实这道普通沟通问题的本人答复，暂时保留原问题");
  const db=core.store;
  db.tx(()=>{
    let list:Input[];
    try{list=answers(core,turn);}catch{throw stale();}
    const one=list[0],q=args.answeredQuestion;
    if(list.length!==1||!q||one.sourceId!==args.sourceId||one.matterId!==args.matterId||one.rev!==args.rev||
        one.obligationId!==args.obligationId||q.todo!==one.answeredQuestion.todo||q.questionRev!==one.answeredQuestion.questionRev||
        q.requestId!==one.answeredQuestion.requestId)throw stale();
    if(!db.run(`update todos set next_kind='wait_for',next_text='本人已在原单聊回复，原事按既有安排跟进，未授权执行',
      question_choices='[]',question_rev=question_rev+1,version=version+1,updated_at=?
      where id=? and state='open' and who='agent' and question_rev=? and next_kind='ask_owner'`,core.clock.now(),q.todo,q.questionRev))throw stale();
    core.journal.add("mark",{text:"external-answer:T"+q.todo+":"+q.questionRev,turn:turn.id,
      status:JSON.stringify({requestId:q.requestId,sourceId:args.sourceId,matterId:args.matterId,rev:args.rev,obligationId:args.obligationId})});
  });
}
