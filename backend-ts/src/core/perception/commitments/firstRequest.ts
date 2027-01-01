import type { Core } from "../../core.ts";
import type { Mail } from "../../inbox.ts";
import type { Turn } from "../../turn.ts";
import { visibleHistory } from "../../knowledge/visibility.ts";
import { subjectVersion } from "../../subjects.ts";

interface Check {
  id: number; source: string; account_key: string; actor_key: string; native_id: string;
  chat_key: string; occurred_at: number; stop_after: number; analysis: string;
}

/** 只从程序核实过的当前信封找原件。一次合批里的补充、群聊上下文和本人发言不能被模型提升成新委托。 */
function trusted(core: Core, mail: Mail, row: Check) {
  if (!mail.sender || !row.actor_key || row.actor_key.startsWith("name:")) return false;
  const name = row.source, scoped = name + ":" + subjectVersion([name, row.account_key]);
  if (mail.sender !== name + ":" + row.actor_key && mail.sender !== scoped + ":" + row.actor_key) return false;
  const packs = core.packages.filter(p => p.id === name && p.matterText && p.matterAudience);
  if (!packs.length) return "offline";
  if (packs.length !== 1) return false;
  try {
    const who = packs[0].matterAudience!(name,row.account_key,row.native_id);
    if (!who || !packs[0].matterText!(name,row.account_key,row.native_id)?.trim()) return "offline";
    return who === "direct" || who === "addressed";
  } catch { return "offline"; }
}

const original = `select s.id,s.source,s.account_key,s.actor_key,s.native_id,s.chat_key,s.occurred_at,s.analysis
  from source_inbox l join source_events s on s.id=l.source_id where l.inbox_id=? and s.kind='chat'
    and s.origin='other' and s.direction='incoming' and s.unavailable is null and s.chat_key is not null
    and s.recipient_key=s.account_key and s.analysis!='ignored'
    and not exists(select 1 from source_events newer where newer.source=s.source and newer.account_key=s.account_key
      and newer.kind='chat' and newer.native_id=s.native_id and newer.id>s.id)
    and not exists(select 1 from source_inbox b join source_events x on x.id=b.source_id
      where b.inbox_id=l.inbox_id and x.kind='chat' and
       (x.source<>s.source or x.account_key<>s.account_key or x.chat_key is not s.chat_key or
        (x.origin='other' and x.actor_key<>s.actor_key)))`;

/** 和分拣结果在同一笔事务里，只登记原件编号。不保存原话，不创建授权、待办或主人消息。 */
export function markFirstRequests(core: Core, mail: Mail, sources: readonly number[]) {
  if (mail.who !== "other" || !mail.sender || !sources.length) return;
  const db = core.store;
  if (!db.get("select 1 from inbox where id=? and route='wake' and who='other' and sender=?",mail.id,mail.sender)) return;
  const ids = new Set(sources.filter(n => Number.isSafeInteger(n) && n > 0));
  for (const row of db.all<Check>(original,mail.id)) {
    if (!ids.has(row.id) || trusted(core,mail,row)!==true) continue;
    db.run(`insert or ignore into first_request_checks(source_id,inbox_id,stop_after,stage)
      values(?,?,coalesce((select max(id) from journal),0),'first')`,row.id,mail.id);
  }
}

/** 先有事项或写了说明尚不够。要有实际行动、下一次安排、明确处置或停止依据。 */
function covered(core: Core, source: number) {
  return !!core.store.get(`select 1 from matter_events e join matters m on m.id=e.matter_id
    where e.source_id=? and (
      e.status='superseded' or m.state!='open' or m.next_at is not null or
      exists(select 1 from matter_links l where l.matter_id=m.id and l.role='owner' and l.to_rev is null
        and (l.entity_type in ('todo','issue','grant','job') or (l.entity_type='turn' and
          exists(select 1 from grants g where json_extract(g.cause,'$.turn')=cast(l.entity_id as integer))))) or
      exists(select 1 from matter_obligations o where o.matter_id=m.id and o.request_id=e.source_id
        and (o.due_at is not null or o.progress!='pending' or o.responsible_key!=(
          select account_key from source_events where id=e.source_id))) or
      exists(select 1 from matter_outbox o where o.matter_id=m.id and o.state not in ('stale','recheck'))
    ) limit 1`,source);
}

/** 不拿重试去跨越主人插话、全停或后来改口。新事实保留给自己的来信及正常巡视。 */
function changed(core: Core, mail: Mail, row: Check) {
  const db = core.store;
  // 同批本人发言已经摆在本轮眼前。标记为待办的原件仍需逐件核实，发过话本身不能等同于已办。
  // 另一个人在同群说话、主人在别处发言或系统代发不能吞掉原委托。
  // 迟到的明确引用若指向同批另一条有效委托，就只限住那一条。未核实的引用不放宽保护。
  return !!db.get("select 1 from journal where id>? and kind='stop' and text like '全停：%' limit 1",row.stop_after)
    || !!db.get("select 1 from inbox where who='owner' and id>? limit 1",mail.id)
    || !!db.get(`select 1 from source_events x where x.kind='chat' and x.source=? and x.account_key=?
        and x.unavailable is null and (x.occurred_at>? or (x.occurred_at=? and x.id>?))
        and ((x.origin='owner' and x.direction='outgoing' and x.recipient_key=? and x.chat_key=?
          and not exists(select 1 from source_inbox i where i.source_id=x.id and i.inbox_id=?)
          and not exists(select 1 from source_parts p join source_events q
            on q.source=x.source and q.account_key=x.account_key and q.chat_key=x.chat_key and q.actor_key=x.recipient_key
            and q.kind='chat' and q.origin='other' and q.occurred_at<=x.occurred_at and q.unavailable is null and q.id<>?
            join first_request_checks c on c.source_id=q.id and c.inbox_id=?
            where p.source_id=x.id and json_extract(p.reply_to,'$.source')=q.source
              and json_extract(p.reply_to,'$.accountKey')=q.account_key and json_extract(p.reply_to,'$.kind')='chat'
              and json_extract(p.reply_to,'$.nativeId')=q.native_id and json_extract(p.reply_to,'$.revision')=q.revision
              and not exists(select 1 from source_events n where n.source=q.source and n.account_key=q.account_key
                and n.kind=q.kind and n.native_id=q.native_id and n.id>q.id)))
          or (x.origin='other' and x.actor_key=? and x.chat_key=? and not exists (
            select 1 from source_inbox i where i.source_id=x.id and (i.inbox_id=?
              or exists(select 1 from first_request_checks c join first_request_turn t on t.inbox_id=c.inbox_id
                join first_request_turn batch on batch.inbox_id=? and batch.turn_id=t.turn_id
                where c.source_id=x.id and c.inbox_id=i.inbox_id))))) limit 1`,
      row.source,row.account_key,row.occurred_at,row.occurred_at,row.id,row.actor_key,row.chat_key,mail.id,row.id,mail.id,row.actor_key,row.chat_key,mail.id,mail.id);
}

function unresolved(core: Core, mail: Mail, stage: "first"|"retry") {
  const db=core.store;
  const rows=db.all<Check>(`select o.*,c.stop_after from (${original}) o join first_request_checks c on c.source_id=o.id
    where c.inbox_id=? and c.stage=? order by o.id`,mail.id,mail.id,stage);
  const pending = rows.filter(row => !covered(core,row.id) && !changed(core,mail,row));
  if (!pending.length) return [];
  if (stage === "first") return pending.map(r=>r.id);
  const verified = pending.map(row => ({id: row.id, status: trusted(core,mail,row)}));
  if (verified.some(r=>r.status==="offline")) return undefined;
  if (!visibleHistory(core,"inbox",mail.id)) return [];
  return verified.filter(r=>r.status===true).map(r=>r.id);
}

/** 只在原回合正常结束、inbox.done 已落库时调用。预算随原件持久化，插话中断和投递重放不再加一次。 */
export function finishFirstRequests(core: Core, turn: Turn) {
  if (turn.void || turn.job || turn.hand || turn.from!=="other") return;
  const db=core.store;
  // 记下 *实际一起读过* 的委托。独立原件不互相抵销；之后新增的改口仍须先核对。
  for (const mail of turn.mails) db.run(`insert or ignore into first_request_turn(inbox_id,turn_id)
    select i.id,? from inbox i join first_request_checks c on c.inbox_id=i.id
    where i.id=? and i.state='done' and i.read_at is not null and c.stage='first'`,turn.id,mail.id);
  for (const mail of turn.mails) {
    if (!db.get(`select 1 from inbox i join first_request_checks c on i.id=c.inbox_id
      where i.id=? and i.state='done' and i.read_at is not null and i.route='wake' and c.stage!='closed'`,mail.id)) continue;
    const ids=unresolved(core,mail,"first")!;
    db.run("update first_request_checks set stage='closed' where inbox_id=?",mail.id);
    if (!ids.length) continue;
    db.run("update first_request_checks set stage='retry' where inbox_id=? and source_id in (select value from json_each(?))",
      mail.id,JSON.stringify(ids));
    db.run("update inbox set state='new',read_at=null,done_at=null where id=? and state='done'",mail.id);
  }
}

// 冷启动可能比账号重连早。保持原外部信封，限次核实可读性；未能核实则交给正常复查。
function defer(core: Core, mail: Mail) {
  const db=core.store;
  const checks=Number(db.get("select checks from first_request_turn where inbox_id=?",mail.id)?.checks ?? 4);
  if (checks>=4) {
    db.run("update first_request_checks set stage='closed' where inbox_id=?",mail.id);
    db.run("update first_request_turn set retry_at=null where inbox_id=?",mail.id);
  } else {
    const due=core.clock.now()+[15,60,180,300][checks]*1000;
    db.run("update first_request_turn set retry_at=?,checks=checks+1 where inbox_id=?",due,mail.id);
  }
}

export function resumeFirstRequests(core: Core) {
  const db=core.store;
  for (const mail of db.all<Mail>(`select i.* from first_request_turn t join inbox i on i.id=t.inbox_id
      where t.retry_at<=? and i.state='done' and i.read_at is null order by t.retry_at limit 12`,core.clock.now())) {
    const ids=unresolved(core,mail,"retry");
    db.tx(()=>{
      if (!ids) return defer(core,mail);
      db.run("update first_request_turn set retry_at=null where inbox_id=?",mail.id);
      if (ids.length) db.run("update inbox set state='new',done_at=null where id=? and state='done'",mail.id);
      else db.run("update first_request_checks set stage='closed' where inbox_id=?",mail.id);
    });
  }
}

/** 只给原始外部回合补一次程序说明，不复制正文、不拼入新主人指令。过期项不阻挡下一批。 */
export function nextFirstMails(core: Core): Mail[] {
  const db=core.store;
  for (;;) {
    const group=core.inbox.next();
    if (group[0]?.who!=="other") return group;
    const ready: Mail[]=[];
    for (const mail of group) {
      if (!db.get("select 1 from first_request_checks where inbox_id=? and stage='retry'",mail.id)) {
        ready.push(mail); continue;
      }
      const ids=unresolved(core,mail,"retry");
      if (!ids?.length) {
        db.tx(()=>{
          if (!ids) defer(core,mail);
          else db.run("update first_request_checks set stage='closed' where inbox_id=?",mail.id);
          core.inbox.done([mail.id]);
        });
        continue;
      }
      const note="首次委托 "+ids.map(n=>"E"+n).join("、")+" 还没找到对应的办理记录。只复核这些原件，检查是否已有任务或主人已接手。" +
        "需要跟进的用原件登记并安排下一步。有旧任务就接着办，不能重复派、扩大授权或主动播报。判断无需办理可用 update_matter 明确略过。";
      ready.push({...mail,note:[mail.note,note].filter(Boolean).join("\n")});
    }
    if (ready.length) return ready;
  }
}
