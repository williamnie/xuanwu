import type { Core } from "../core.ts";
import type { Mail } from "../inbox.ts";
import { Refused, type Turn } from "../turn.ts";
import type { ChatFact, Evidence, Judgment } from "./contracts.ts";
import { MATTER_VERSION } from "./contracts.ts";
import { linkMatter, recordFacts } from "./store.ts";
import { normalizeChat } from "../perception/chat/normalizeChat.ts";
import { commitDecision, loadMatter, propose } from "./integration.ts";

import { readChat } from "./sources.ts";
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
    if (turn.job || turn.hand || !["other","feed"].includes(turn.from)) return [];
    const ids = turn.mails.flatMap(mail => this.db.all(`select s.id,p.segments from source_inbox i join source_events s on s.id=i.source_id left join source_parts p on p.source_id=s.id
      where i.inbox_id=? and s.kind='chat' and s.unavailable is null order by s.occurred_at,s.id limit 16`, mail.id).map(r => "E"+r.id + (r.segments ? " 分句 " + JSON.parse(r.segments).map((p: string[]) => p[0]).join("、") : "")));
    const related: string[] = [];
    // 仅以同一平台账号下已核实的收件人查候选，不让同名用户或群里其他人继承责任。
    for (const mail of turn.mails.slice(-8)) {
      const rows = this.db.all(`select distinct lower(hex(m.id)) as mid,m.goal,m.rev,o.progress,o.id as oid,o.deliverable
        from source_inbox i join source_events s on s.id=i.source_id
        join source_events r on r.source=s.source and r.account_key=s.account_key and (case r.origin when 'other' then r.actor_key else r.recipient_key end)=s.recipient_key
        join matter_obligations o on o.request_id=r.id join matters m on m.id=o.matter_id
        where i.inbox_id=? and s.origin='owner' and s.direction='outgoing' and r.origin in ('other','owner')
          and s.unavailable is null and r.unavailable is null and m.state='open' and s.occurred_at>=r.occurred_at
        limit 6`, mail.id);
      for (const row of rows) related.push("│ " + JSON.stringify(["matter:v1:" + row.mid,row.rev,row.goal,row.oid,row.deliverable,row.progress]));
    }
    return [...(ids.length ? ["本轮可核对的原件：" + ids.join("、")] : []),
      ...(related.length ? ["主人亲自说过话的相关事项。区分收到和真正通知，请核对这次结果。", ...new Set(related)] : []),
      ...this.candidates(turn)];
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
      bind("inbox", String(mail.id));
      bind(type, String(entity));
    });
  }

  private candidates(turn: Turn) {
    if (turn.job || turn.hand) return [];
    const mail = turn.mails.at(-1);
    if (!mail) return [];
    const db = this.db;
    if (turn.from !== "other" || !mail.sender || !turn.mails.every(m => m.sender === mail.sender && m.channel === mail.channel)) return [];
    const rows = db.all(`select distinct i.id as inbox,lower(hex(m.id)) as mid,m.goal,m.rev,m.state,j.entity_id job from matter_links src
      join inbox i on i.id=src.entity_id join matters m on m.id=src.matter_id
      left join matter_links j on j.matter_id=m.id and j.entity_type='job'
      where src.entity_type='inbox' and i.sender=? and i.channel=? and i.who='other' and m.state in ('open','paused')
      order by m.updated_at desc limit 8`, mail.sender, mail.channel).filter(r => this.sameOrigin(r.inbox, mail.id));
    return rows.length ? ["相关事项候选，请按原话判断补充、独立新事或暂停。不能沿用另一件事的批准。",
      ...rows.map(r => "│ " + JSON.stringify(["matter:v1:" + r.mid, r.goal, r.state, r.job ? "J" + r.job : "未派单"]))] : [];
  }
}
