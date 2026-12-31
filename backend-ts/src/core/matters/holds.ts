import type { Core } from "../core.ts";
import type { ChatFact } from "./contracts.ts";
import { matterKey } from "./store.ts";

const negative = /(?:先别|先不|先不要|暂缓|暂停|不要再|不要|别|停下|停止|等一等|等一下|等等)\s*(?:再|继续)?\s*(?:发|推|上|部署|执行|改|动|做|发布)|^(?:等等|先停下|先别动|暂停|停一下|暂缓)[啊吧了。！!， ]*$|\b(?:hold off|pause|stop)\b/iu;
const history = /(?:昨天|上次|刚才说|之前|以前|当时|已经|他说|她说|原来|曾经|要是|如果|不是让|不用暂停|取消暂停)/;
const normal = (s: string) => s.replace(/(?:请|把|先|再|部署|暂停|发版|上线|发布|继续|了|吧|别|不要|推送|执行|暂缓|一下|等|改动|停止|停下|的|项目|分支|hold off|pause|stop|deploy)/gi, "")
  .trim().toLowerCase().split(/[\s,，。；;！!、]+/).filter(Boolean);
function includes(text: string, token: string) {
  return /^[a-z\d_-]+$/.test(token) ? text.split(/[^a-z\d_-]+/).includes(token) : text.includes(token);
}

/** 只按同账号、同会话和同一原请求人限住未开工的动作。歧义保留原卡，绝不代主人取消。 */
export function holdRequests(core: Core, f: ChatFact, sourceId: number) {
  if (f.origin !== "other" || f.direction !== "incoming" || f.unavailable) return false;
  const db = core.store;
  const bound = db.all(`select distinct i.inbox_id,e.matter_id,s.native_id from source_events s join source_inbox i on s.id=i.source_id
    join matter_events e on s.id=e.source_id join matters m on m.id=e.matter_id
    where m.state in ('open','paused') and s.source=? and s.account_key=? and s.chat_key=? and s.origin='other'
    and s.actor_key=? and s.occurred_at<=? and s.id<>? and e.status!='superseded'`,
    f.source, f.accountKey, f.chatKey, f.actorKey, f.occurredAt, sourceId);
  if (!bound.length) return false;
  const clauses = f.text.trim().split(/[，。；,;!！\n]/).map(c => c.trim());
  const pauses = clauses.filter(c => negative.test(c) && !history.test(c));
  const amended = bound.some(b => b.native_id === f.nativeId);
  if (!pauses.length && !amended) return true;
  const continuing = clauses.filter(c => /继续|照常|照旧/.test(c) && !negative.test(c)).flatMap(normal);
  const candidates = core.gate.open().flatMap(row => {
    if (!["card","waiting","counting"].includes(row.state) || row.action !== "job_code") return [];
    const cause = JSON.parse(row.cause);
    if (cause.from !== "other") return [];
    const matches = bound.filter(b => cause.mails?.includes(b.inbox_id) &&
      (amended ? b.native_id === f.nativeId : !f.replyTo || f.replyTo.nativeId === b.native_id));
    if (!matches.length) return [];
    const args = JSON.parse(row.args);
    const text = [args.task, args.project, args.branch, args.environment].join(" ").toLowerCase();
    if (continuing.some(token => includes(text, token))) return [];
    return [{ row, text, matches }];
  });
  for (const pause of amended ? [""] : pauses) {
    const targets = normal(pause);
    const exact = candidates.filter(c => targets.some(token => includes(c.text, token)));
    for (const { row, matches } of exact.length ? exact : candidates) {
      db.run("update grants set held=1,note=?,updated_at=? where id=? and state in ('card','counting','waiting')",
        "原请求有变化，先核实是否继续", core.clock.now(), row.id);
      for (const b of matches) db.run("insert or ignore into matter_holds values(?,?,?)", row.id, sourceId, b.matter_id);
    }
  }
  return true;
}

export function releaseHolds(core: Core, id: string, invalidate: boolean) {
  const db = core.store, mid = matterKey(id);
  for (const r of db.all("select grant_id from matter_holds where matter_id=?", mid)) {
    db.run("delete from matter_holds where grant_id=? and matter_id=?", r.grant_id, mid);
    if (invalidate) core.gate.cancel(r.grant_id, "原请求已变，不能沿用之前的操作");
    else db.run(`update grants set held=0,note='',updated_at=? where id=? and state='card'
      and not exists (select 1 from matter_holds where grant_id=?)`, core.clock.now(), r.grant_id, r.grant_id);
  }
}

/** 主人亲自指定了事项，冻结该事项尚未启动的派活。没有给过的新范围必须重新批。 */
export function holdMatter(core: Core, id: string, source: number) {
  const db = core.store, mid = matterKey(id);
  const grants = db.all(`select distinct g.id from grants g join matter_links l on l.matter_id=?
    and l.role='owner' and l.to_rev is null where g.action='job_code' and g.state in ('card','counting','waiting')
    and (l.entity_type='turn' and l.entity_id=cast(json_extract(g.cause,'$.turn') as text)
      or l.entity_type='inbox' and exists (select 1 from json_each(g.cause,'$.mails') where value=l.entity_id+0)
      or l.entity_type='todo' and l.entity_id=cast(g.todo as text))`, mid);
  for (const g of grants) {
    db.run("insert or ignore into matter_holds values(?,?,?)", g.id,source,mid);
    db.run("update grants set held=1,note=?,updated_at=? where id=?", "原请求有变化，先核实是否继续",core.clock.now(),g.id);
  }
}
