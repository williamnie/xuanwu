import type { Core } from "../core.ts";
import type { Store } from "../db.ts";
import type { Mail } from "../inbox.ts";
import { MATTER_VERSION, type ChatFact, type Evidence, type Fact, type Obligation } from "./contracts.ts";
import { matterKey } from "./store.ts";

type Row = Record<string, any>;
export function originalFact(row: Row, text = ""): ChatFact {
  const parts: [string, number, number][] | undefined = row.segments && JSON.parse(row.segments);
  return { v: MATTER_VERSION, source: row.source, accountKey: row.account_key, kind: "chat",
    nativeId: row.native_id, revision: row.revision, origin: row.origin, actorKey: row.actor_key,
    chatKey: row.chat_key, recipientKey: row.recipient_key, occurredAt: row.occurred_at,
    receivedAt: row.received_at, ref: row.ref, text, direction: row.direction,
    ...(parts ? { segments: parts.map(([id, start, end]) => ({ id, text: start < 0 ? "" : text.slice(start, end) })) } : {}),
    ...(row.reply_to ? { replyTo: JSON.parse(row.reply_to) } : {}),
    ...(row.unavailable ? { unavailable: row.unavailable } : {}) };
}

export function readChat(core: Core, row: Row) {
  const pack = core.packages.find(p => p.id === row.source && p.matterText);
  const text = pack ? pack.matterText!(row.source, row.account_key, row.native_id)
    : core.store.get<Mail>(`select i.* from inbox i join source_inbox b on i.id=b.inbox_id
      where b.source_id=? and i.who in ('owner','feed','other') order by i.id limit 1`, row.id)?.body;
  return originalFact(pack && text === undefined ? { ...row, unavailable: "missing" } : row, text);
}

export function evidence(f: Fact, segmentId?: string): Evidence {
  const { source, accountKey, nativeId, revision, kind } = f;
  return { source, accountKey, nativeId, revision, kind, ...(segmentId ? { segmentId } : {}) };
}

export function materialsOf(core: Core, id: string): Fact[] {
  return core.store.all(`select s.*,p.segments,p.reply_to,r.fact from matter_events e join source_events s on e.source_id=s.id
    left join source_parts p on p.source_id=s.id left join matter_proofs r on r.source_id=s.id
    where e.matter_id=? order by e.seq`, matterKey(id)).flatMap(row =>
      row.kind === "chat" ? [readChat(core, row)] : row.fact ? [JSON.parse(row.fact)] : []);
}

export function sourceRisk(db: Store, id: string, ob: Obligation, since: number) {
  const mid = matterKey(id), { source, accountKey, recipientKey, chatKey } = ob.beneficiary;
  const request = db.get(`select s.id,s.unavailable,s.occurred_at,s.actor_key,s.chat_key,s.origin from source_events s
    join matter_obligations o on o.request_id=s.id where o.matter_id=? and o.id=?`, mid, ob.id);
  if (!request || request.unavailable || request.chat_key !== chatKey || db.get(`select 1 from source_events
      where source=? and account_key=? and kind='chat' and native_id=? and id>?`, source, accountKey, ob.request.nativeId, request.id))
    return "原请求已修改、撤回或不可用，先核对最新版本";
  if (db.get(`select 1 from source_offsets where source=? and account_key=? and gap is not null and
      (object_key=? or exists (select 1 from source_events s where s.source=? and s.account_key=? and s.chat_key=object_key
        and (s.actor_key=? or s.recipient_key=?)))`, source, accountKey, chatKey, source, accountKey, recipientKey, recipientKey))
    return "原会话存在消息缺口，先核实回话情况";
  // 群里的旁人不能改变这项沟通。另一会话里主人给同一人的话，即使主脑还没接到，也先拦住。
  if (db.get(`select 1 from source_events s where s.source=? and s.account_key=? and s.kind='chat'
      and s.origin='owner' and s.direction='outgoing' and (s.recipient_key=? or s.chat_key=? and s.recipient_key is null)
      and s.occurred_at>=? and s.id<>? and s.unavailable is null and s.analysis!='ignored'
      and not exists (select 1 from matter_obligations o,json_each(o.evidence_refs) e
        where o.matter_id=? and json_extract(e.value,'$.kind')='chat'
        and json_extract(e.value,'$.source')=s.source and json_extract(e.value,'$.accountKey')=s.account_key
        and json_extract(e.value,'$.nativeId')=s.native_id and json_extract(e.value,'$.revision')=s.revision)`,
    source, accountKey, recipientKey, chatKey, Math.max(request.occurred_at, since), request.id, mid))
    return "主人已向当事人发言，请核实是否说过本次结果";
}
