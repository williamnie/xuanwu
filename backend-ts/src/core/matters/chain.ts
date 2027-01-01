import type { Core } from "../core.ts";
import type { Mail } from "../inbox.ts";
import { Refused, type Turn } from "../turn.ts";
import type { ChatFact, Evidence, Judgment } from "./contracts.ts";
import { MATTER_VERSION } from "./contracts.ts";
import { linkMatter, recordFacts } from "./store.ts";
import { normalizeChat } from "../perception/chat/normalizeChat.ts";
import { commitDecision, loadMatter, propose } from "./integration.ts";

import { faultParts, fillMissingPositions, noteParts, preserveFaults } from "./coverage.ts";
import { evidence, readChat } from "./sources.ts";
import { matchingQuote, readableRequest } from "./supplement.ts";
import { visibleHistory } from "../knowledge/visibility.ts";
import { subjectVersion } from "../subjects.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { holdMatter, holdRequests } from "./holds.ts";
import { intent } from "./lifecycle.ts";

export class MatterChain {
  constructor(private core: Core) {}
  private get db() { return this.core.store; }
  receive(f: ChatFact) {
    const { source, accountKey, chatKey, kind, v, ...message } = f;
    const stream = { source, accountKey, objectKey: chatKey };
    const result = normalizeChat({ v, ...stream, messages: [{ ...message, chatKey, visibility: "allowed" }],
      next: { ...stream, cursor: null, gap: null, coveredThrough: null } }, null);
    if (result.status !== "ok" || !result.facts.length) return false;
    return this.db.tx(() => {
      const [sourceId] = recordFacts(this.db, result.facts);
      fillMissingPositions(this.db,sourceId,f);
      preserveFaults(this.core,sourceId,f);
      if (f.segments?.length && f.origin==="other") {
        const old=this.db.get(`select s.*,p.segments,p.reply_to,lower(hex(m.id)) mid,m.rev
          from source_events s join matter_events e on e.source_id=s.id join matters m on m.id=e.matter_id
          join source_parts p on p.source_id=s.id where s.id=? and s.unavailable is null and p.segments is not null
          and m.state='open' and e.status!='superseded' and exists(select 1 from matter_obligations o
            where o.request_id=s.id and o.matter_id=m.id)
          and not exists(select 1 from matter_links l where l.matter_id=m.id and l.entity_type in ('scope_point','scope_note')
            and l.entity_id=cast(s.id as text) and l.from_rev=m.rev)`,sourceId);
        // 升级前的真实原件重复投递只补位置，使用库里原有的分句编号，不按新的拆分重排旧责任。
        if (old && readableRequest(this.core,old.mid)) noteParts(this.db,"matter:v1:"+old.mid,old.rev,sourceId,readChat(this.core,old));
      }
      const revised = this.db.all(`select distinct lower(hex(m.id)) mid,m.rev,m.goal from source_events s
        join matter_events e on e.source_id=s.id join matters m on m.id=e.matter_id
        where s.source=? and s.account_key=? and s.kind='chat' and s.native_id=? and s.id<?
          and s.actor_key=? and s.chat_key=? and s.origin=? and e.status!='superseded' and m.state in ('open','paused')`,
        f.source, f.accountKey, f.nativeId, sourceId, f.actorKey, f.chatKey, f.origin);
      for (const row of revised) {
        const id = "matter:v1:" + row.mid;
        this.db.run(`update matter_events set status='superseded' where lower(hex(matter_id))=? and source_id in
          (select id from source_events where source=? and account_key=? and kind='chat' and native_id=? and id<?)`,
          row.mid,f.source,f.accountKey,f.nativeId,sourceId);
        recordFacts(this.db,[f],{ matter: { id, goal: row.goal } });
        intent(this.db,id,row.rev,"suggest",f.actorKey,sourceId,row.goal,null);
        holdMatter(this.core,id,sourceId);
        this.db.run("update matters set next_ref=?,next_at=? where lower(hex(id))=?", "原件已改动或撤回，请核对最新范围",this.core.clock.now(),row.mid);
      }
      const held = revised.length > 0 || holdRequests(this.core, f, sourceId);
      return held || f.origin === "owner" && !!f.recipientKey && !!this.db.get(`select 1 from matter_obligations o
        join matters m on m.id=o.matter_id where m.state='open' and json_extract(o.beneficiary_key,'$.source')=?
        and json_extract(o.beneficiary_key,'$.accountKey')=? and json_extract(o.beneficiary_key,'$.recipientKey')=?`,
        f.source, f.accountKey, f.recipientKey);
    });
  }
  associate(inbox: number, refs: readonly Evidence[]) {
    for (const e of refs) this.db.run(`insert or ignore into source_inbox(source_id,inbox_id)
      select id,? from source_events where source=? and account_key=? and native_id=? and revision=? and kind='chat'`,
      inbox, e.source, e.accountKey, e.nativeId, e.revision);
  }
  /** 绑定发件人以原件认证过的组织账号为准。旧渠道没有该身份时，仅允许同渠道的本地旧记录。 */
  sameOrigin(original: number, next: number) {
    const find = (id: number) => this.db.all(`select distinct s.source,s.account_key,s.chat_key,s.actor_key
      from source_inbox i join source_events s on s.id=i.source_id
      where i.inbox_id=? and s.kind='chat' and s.origin='other' and s.source!='inbox' and s.unavailable is null`, id);
    const a = find(original), b = find(next);
    if (!a.length && !b.length) return true;
    return a.length === 1 && b.length === 1 && a[0].source === b[0].source && a[0].account_key === b[0].account_key
      && a[0].chat_key === b[0].chat_key && a[0].actor_key === b[0].actor_key;
  }
  /** 不从消息先后或标题猜归属。每次按原件、当前信箱、原账号、有效修订和可读性重核。 */
  selection(turn: Turn, source?: number, todo?: number, creating = false) {
    if (turn.job || turn.void || turn.hand || !["other", "feed"].includes(turn.from)) return;
    const rows = this.db.all(`select distinct s.*,b.inbox_id,lower(hex(m.id)) mid,m.rev,
        exists(select 1 from matter_links t where t.matter_id=m.id and t.role='owner'
          and t.entity_type='todo' and t.entity_id=? and t.to_rev is null) matches
      from source_inbox b join source_events s on b.source_id=s.id
      join matter_events e on e.source_id=s.id join matters m on m.id=e.matter_id
      where b.inbox_id in (select value from json_each(?)) and s.kind='chat'
        and (s.origin='owner' or (s.origin='other' and ?='other'))
        and e.status!='superseded' and m.state='open'
        and (exists(select 1 from matter_obligations o where o.matter_id=m.id and o.request_id=s.id)
          or (s.origin='owner' and s.recipient_key is null and e.status='processed' and m.next_at is not null))`,
      String(todo), JSON.stringify(turn.mails.map(m => m.id)), turn.from);
    if (!rows.length) return;
    let choices = rows.filter(r => (source === undefined || r.id === source) && (todo === undefined || r.matches));
    if (creating && source === undefined && turn.trackedSources?.size)
      choices = choices.filter(r => turn.trackedSources!.has(r.id));
    if (new Set(choices.map(r => r.mid)).size !== 1) {
      if (!creating && !todo && !turn.step?.startsWith("job_") && source === undefined) return;
      throw new Refused("请用当前来信的原件编号明确待办，派工请指定对应的 T 编号");
    }
    const row = choices[0], mail = turn.mails.find(m => m.id === row.inbox_id)!;
    const db = this.db, from = db.get<Mail>("select * from inbox where id=?", mail.id);
    if (!from || from.who !== turn.from || from.who !== mail.who || from.body !== mail.body || from.channel !== mail.channel ||
      from.sender !== mail.sender || from.key !== mail.key || row.unavailable || readChat(this.core, row).unavailable ||
      (row.origin === "other" ? !from.sender || row.direction !== "incoming" : row.direction !== "outgoing") ||
      (row.origin === "owner" && turn.from === "other" && row.recipient_key && !db.get(`select 1 from source_inbox b
        join source_events s on s.id=b.source_id where b.inbox_id=? and s.kind='chat' and s.origin='other'
        and s.direction='incoming' and s.unavailable is null and s.actor_key=?`, mail.id, row.recipient_key)) ||
      db.get(`select 1 from source_events x where x.source=? and x.account_key=? and x.kind='chat' and x.native_id=? and x.id>?`,
        row.source, row.account_key, row.native_id, row.id) ||
      db.get(`select 1 from source_inbox b join source_events x on x.id=b.source_id where b.inbox_id=? and x.kind='chat'
        and (x.source<>? or x.account_key<>? or x.chat_key is not ? or (x.origin=? and x.actor_key<>?))`,
        mail.id, row.source, row.account_key, row.chat_key, row.origin, row.actor_key))
      throw new Refused("这条原件与当前来信不符或已失效");
    return { mid: String(row.mid), rev: Number(row.rev), mail, personal: row.origin === "owner",
      sources: choices.map(r => r.id as number) };
  }
  bind(mail: Mail, type: string, entity: number) { this.track(mail, type, entity); }
  context(turn: Turn): string[] {
    if (turn.job || turn.hand || turn.void || !["other","feed"].includes(turn.from)) return [];
    const db=this.db, names:string[]=[], related=new Set<string>();
    for (const mail of turn.mails.slice(-8)) {
      const saved=db.get<Mail>("select * from inbox where id=?",mail.id);
      if (!saved || saved.who!==turn.from || saved.who!==mail.who || saved.sender!==mail.sender ||
          saved.body!==mail.body || saved.key!==mail.key || saved.channel!==mail.channel ||
          saved.received_at!==mail.received_at || !visibleHistory(this.core,"inbox",mail.id)) continue;
      const scopes=db.all(`select distinct s.source,s.account_key,s.chat_key from source_inbox i join source_events s on s.id=i.source_id
        where i.inbox_id=? and s.kind='chat' limit 2`,mail.id);
      if (scopes.length>1) continue;
      const rows=db.all(`select s.*,p.segments,p.reply_to from source_inbox i join source_events s on s.id=i.source_id
        left join source_parts p on p.source_id=s.id where i.inbox_id=? and s.kind='chat' order by s.occurred_at desc,s.id desc limit 16`,mail.id);
      // 无平台原件的旧信只按旧 inbox 身份查，决不能回退到同名的钉钉或飞书账号。
      if (!rows.length && !mail.key && mail.who==="other" && mail.sender) {
        this.candidates(related,{source:"inbox",accountKey:"local",chatKey:mail.channel,peer:mail.sender,mail});
        continue;
      }
      for (const row of rows) {
        const f=readChat(this.core,row);
        if (f.unavailable || !f.text.trim()) continue;
        names.push("E"+row.id+(f.segments?.length ? " 分句 "+f.segments.map(p=>p.id).join("、") : ""));
        const faults=faultParts(this.core,f);
        if (faults.length) names.push("E"+row.id+" 有多处异常，需要逐项核实。按 segmentId "+faults.map(p=>p.id).join("、")+
          " 分别 track 具体目标。没有要求派工时只留复查安排，不能把一次答复当成整件交付");
        const peer=f.origin==="owner" && f.direction==="outgoing" ? f.recipientKey
          : f.origin==="other" && f.direction==="incoming" && mail.who==="other" ? f.actorKey : undefined;
        if (mail.who==="other") {
          const named=f.source+":"+subjectVersion([f.source,f.accountKey]);
          if (!peer || !mail.sender || (f.source==="inbox" ? mail.sender!==peer :
              mail.sender!==f.source+":"+peer && mail.sender!==named+":"+peer)) continue;
        }
        if (peer && !peer.startsWith("name:")) {
          this.candidates(related,{source:f.source,accountKey:f.accountKey,chatKey:f.chatKey,peer,mail,f,sourceId:row.id});
          if (mail.who==="feed" && f.origin==="owner") this.notices(related,f,row.id);
        }
      }
    }
    if (turn.from==="other" && turn.mails.some(m=>m.sender!==turn.mails[0].sender || m.channel!==turn.mails[0].channel)) return [];
    return [...(names.length ? ["本轮可核对的原件："+names.join("、")] : []),
      ...(related.size ? ["相关事项候选。只补资料用 update_matter 的 supplement，传本轮 sourceId、原 matterId、rev 和 obligationId。先核实原任务，改期、暂停、独立新事另行处理，不能沿用旧批准。", ...related] : [])];
  }
  private track(mail: Mail, type: string, entity: number) {
    if (!mail.sender || mail.who !== "other") return;
    const db = this.db;
    db.tx(() => {
      const rows = db.all(`select s.*,p.segments,p.reply_to from source_inbox i join source_events s on i.source_id=s.id left join source_parts p on p.source_id=s.id
        where i.inbox_id=? and s.kind='chat' and s.origin='other' order by occurred_at,s.id`, mail.id);
      const facts: ChatFact[] = rows.length ? rows.map(r => readChat(this.core, r)) : [{
        v: MATTER_VERSION, source: "inbox", accountKey: "local", nativeId: String(mail.id), revision: "1",
        origin: "other", actorKey: mail.sender!, chatKey: mail.channel, recipientKey: "local", direction: "incoming",
        kind: "chat", ref: "inbox:" + mail.id, occurredAt: mail.said_at, receivedAt: mail.received_at, text: mail.body,
      }];
      // 明确认领过的同一原件沿用原事项。多项请求无法唯一绑定时不擅自挑选。
      const prior = db.all(`select distinct lower(hex(e.matter_id)) id from source_inbox i join matter_events e on e.source_id=i.source_id
        join source_events s on s.id=i.source_id where i.inbox_id=? and s.origin='other' and e.status!='superseded'`, mail.id);
      if (prior.length > 1) {
        for (const row of prior) {
          const id = "matter:v1:" + row.id, snap = loadMatter(db, id);
          linkMatter(db, id, { type, entityId: String(entity), role: "candidate", fromRev: snap.rev });
        }
        return;
      }
      if (prior.length) {
        // 已经明确认领某条原件，不再把这一批里的其他原件补写进这个事项。
        const id = "matter:v1:" + prior[0].id, snap = loadMatter(db, id);
        for (const [kind, ref] of [["inbox", mail.id], [type, entity]] as const)
          linkMatter(db, id, { type: kind, entityId: String(ref), role: "owner", fromRev: snap.rev });
        return;
      }
      const id = "mail:" + mail.id;
      const goal = "跟进" + mail.name.slice(0, 48) + "的请求";
      const sources = recordFacts(db, facts, { matter: { id, goal }, inboxIds: [mail.id] });
      const snapshot = loadMatter(db, id);
      if (!snapshot.obligations.length && snapshot.state === "open") {
        const evidence = snapshot.events.map(e => e.evidence);
        const judgment: Judgment = { choice: "create", candidates: [], reason: "已受理原请求", evidence, operations: [],
          changes: [{ request: evidence.at(-1)!, purpose: "核实并交代结果", proposal: "promise", evidence: [] }],
          next: { kind: "wait", reason: "等执行结果" } };
        commitDecision(db, propose(db, snapshot, facts, judgment));
        intent(db, id, snapshot.rev, "adopt", facts.at(-1)!.actorKey, sources.at(-1)!, null, goal);
      }
      const bind = (kind: string, entityId: string) => linkMatter(db, id, { type: kind, entityId, role: "owner", fromRev: snapshot.rev });
      for (const [i,f] of facts.entries()) noteParts(db,id,snapshot.rev,sources[i],f);
      bind("inbox", String(mail.id));
      bind(type, String(entity));
    });
  }

  /** 只有本人主动发言的独立回合可核对跨会话通知。只给已交付的责任编号，不显示旧会话原话、任务或授权。 */
  private notices(lines:Set<string>, f:ChatFact, sourceId:number) {
    if (lines.size>=8 || !f.recipientKey) return;
    const rows=this.db.all(`select distinct m.id mid,m.rev,o.id oid
      from matter_obligations o join matters m on m.id=o.matter_id
      join source_events r on r.id=o.request_id join matter_events e on e.source_id=r.id and e.matter_id=m.id
      join json_each(o.evidence_refs) ev join source_events d on d.source=json_extract(ev.value,'$.source')
        and d.account_key=json_extract(ev.value,'$.accountKey') and d.native_id=json_extract(ev.value,'$.nativeId')
        and d.revision=json_extract(ev.value,'$.revision') and d.kind=json_extract(ev.value,'$.kind')
      where m.state='open' and o.progress='delivered' and o.responsible_key=? and r.source=? and r.account_key=? and r.chat_key<>?
        and r.kind='chat' and r.unavailable is null and e.status!='superseded'
        and json_extract(o.beneficiary_key,'$.recipientKey')=? and json_extract(o.beneficiary_key,'$.accountKey')=r.account_key
        and json_extract(o.beneficiary_key,'$.source')=r.source and json_extract(o.beneficiary_key,'$.chatKey')=r.chat_key
        and d.kind='delivery' and d.scope_rev=m.rev and d.unavailable is null and d.occurred_at<? limit 8`,
      f.accountKey,f.source,f.accountKey,f.chatKey,f.recipientKey,f.occurredAt);
    for (const row of rows) {
      if (lines.size>=8) break;
      if (readableRequest(this.core,row.mid))
        lines.add("│ "+JSON.stringify({sourceId,matterId:"matter:v1:"+Buffer.from(row.mid).toString("hex"),
          rev:row.rev,obligationId:row.oid,notice:"仅核对是否已向原当事人通知本次交付，不可补充或派工"}));
    }
  }

  /** 这条原件所在的同一会话里，和来信人还没了结的事。拒绝时给主脑核对，不代它选。 */
  relatedTo(mail: Mail, f: ChatFact, sourceId: number) {
    const lines=new Set<string>(), peer=f.origin==="owner" ? f.recipientKey : f.actorKey;
    if (peer && f.chatKey && !peer.startsWith("name:")) this.candidates(lines,{source:f.source,accountKey:f.accountKey,chatKey:f.chatKey,peer,mail,f,sourceId});
    return [...lines];
  }

  /** 同账号同会话内只展示原件和当前版本已核实的关联。附带旧引用时不能靠时间猜归属。 */
  private candidates(lines:Set<string>, input:{source:string;accountKey:string;chatKey:string;peer:string;mail:Mail;f?:ChatFact;sourceId?:number}) {
    if (lines.size>=8) return;
    const {source,accountKey,chatKey,peer,mail,f,sourceId}=input, db=this.db;
    const rows=db.all(`select s.*,p.segments,p.reply_to,m.id mid,m.rev,m.state,m.next_at,o.id oid,o.segment_id,o.progress,
        (select count(*) from matter_obligations other where other.matter_id=m.id) total
      from source_events s join matter_obligations o on o.request_id=s.id join matters m on m.id=o.matter_id
      join matter_events e on e.matter_id=m.id and e.source_id=s.id left join source_parts p on p.source_id=s.id
      where s.source=? and s.account_key=? and s.chat_key=? and s.kind='chat' and s.unavailable is null
        and ((s.origin='other' and s.direction='incoming' and s.actor_key=?)
          or (s.origin='owner' and s.direction='outgoing' and s.recipient_key=?))
        and json_extract(o.beneficiary_key,'$.recipientKey')=? and json_extract(o.beneficiary_key,'$.chatKey')=s.chat_key
        and json_extract(o.beneficiary_key,'$.accountKey')=s.account_key and json_extract(o.beneficiary_key,'$.source')=s.source
        and e.status!='superseded' and m.state in ('open','paused') and o.progress in ('pending','responded','delivered')
        and s.occurred_at<=? and s.id!=? and not exists(select 1 from source_events n where n.source=s.source and n.kind='chat'
          and n.account_key=s.account_key and n.native_id=s.native_id and n.id>s.id)
      order by s.occurred_at desc,s.id desc limit 32`, source,accountKey,chatKey,peer,peer,peer,f?.occurredAt??mail.said_at,sourceId??0);
    for (const row of rows) {
      if (lines.size>=8) break;
      if (!readableRequest(this.core,row.mid)) continue;
      const original=readChat(this.core,row);
      if (original.unavailable || !original.text.trim()) continue;
      if (f?.replyTo && sourceId && !matchingQuote(this.core,f,sourceId,row.mid,row.rev,
        {request:evidence(original,row.segment_id??undefined),id:row.oid},row.id)) continue;
      const items=db.all(`select distinct t.id,t.state from matter_links l join todos t on t.id=cast(l.entity_id as integer)
        where l.entity_type='todo' and l.role='owner' and l.matter_id=? and l.from_rev=? and l.to_rev is null
          and (?=1 or exists(select 1 from matter_links x where x.matter_id=l.matter_id and x.from_rev=l.from_rev
            and x.to_rev is null and x.entity_type='obligation_todo' and x.entity_id=l.entity_id and x.role=?)) limit 2`,
        row.mid,row.rev,row.total,row.oid);
      const todo=items.length===1 ? items[0]:undefined;
      if (todo && !visibleHistory(this.core,"todos",todo.id)) continue;
      const job=db.get(`select j.id,j.state from matter_links l join jobs j on j.id=cast(l.entity_id as integer)
        where l.entity_type='job' and l.role='owner' and l.matter_id=? and l.from_rev=? and l.to_rev is null
          and (?=1 or j.todo=?) order by j.id desc limit 1`,row.mid,row.rev,row.total,todo?.id??null);
      const following=row.state==="open" && (todo?.state==="open" || !!job && ["running","deferred"].includes(job.state)
        || !items.length && !job && row.total===1 && row.next_at!==null);
      // 不附带主人后来改写的任务标题、说明、授权或其他人的原话。
      const subject=(row.segment_id ? original.segments?.find(s=>s.id===row.segment_id)?.text : original.text)?.split(/\n> 引用 /)[0];
      const requestText=original.origin==="other" && subject ? redactSensitiveText(subject).replace(/https?:\/\/\S+/gi,"[链接]").slice(0,110) : undefined;
      lines.add("│ "+JSON.stringify({sourceId,request:"E"+row.id,requestText,matterId:"matter:v1:"+Buffer.from(row.mid).toString("hex"),
        rev:row.rev,obligationId:row.oid,todo:todo ? "T"+todo.id : undefined, job:job ? "J"+job.id : undefined,
        state:row.state,progress:row.progress,following}));
    }
  }
}
