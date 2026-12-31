import { linkCandidates, visibleHistory, visibleMatter } from "./visibility.ts";
export { historyReader, visibleHistory } from "./visibility.ts";
import type { Core } from "../core.ts";
import type { Mail } from "../inbox.ts";
import type { Turn } from "../turn.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { anchors, liveSource } from "./store.ts";
import { categoryNames, trustedMail, visibleMemory, type MemoryBasis } from "./provenance.ts";
import type { Remembered } from "../memory.ts";

export { createKnowledgeStore, indexMatterEvidence, recordRelation } from "./store.ts";
export { correctRelation } from "./relations.ts";
export { rememberForTurn, forgetForTurn } from "./provenance.ts";

type Hit = { id: number; mid: Buffer; goal: string; gap: number; occurred_at: number };
const brief = (text: string) => redactSensitiveText(text)
  .replace(/https?:\/\/\S+/gi, "[链接]").replace(/\s+/g, " ").trim().slice(0, 130);
const select = `select s.id, m.id mid,m.goal,s.occurred_at,
  exists(select 1 from source_offsets o where o.source=s.source and o.account_key=s.account_key
    and o.object_key=s.chat_key and o.gap is not null) gap
  from source_events s join knowledge_sources k on k.source_id=s.id join matter_events e on e.source_id=s.id
  join matters m on m.id=e.matter_id where ${liveSource} and e.status!='superseded'
  and (s.kind='chat' or s.scope_rev=m.rev)`;

// 来信中的显示名、频道标题和模型参数都不能扩大查找范围。
function evidence(core: Core, mails: Mail[], query: string) {
  const db = core.store, owner = mails[0].who === "owner", ids = mails.map(m => m.id);
  const now = ids.map(() => "?").join(",");
  const scoped = owner ? "" : `and s.kind='chat' and exists (
    select 1 from source_inbox i join source_events cur on cur.id=i.source_id
    where i.inbox_id in (${now}) and cur.unavailable is null and cur.kind='chat' and cur.origin='other'
    and cur.source=s.source and cur.account_key=s.account_key and cur.chat_key=s.chat_key and cur.actor_key=s.actor_key)`;
  const params = owner ? [] : ids;
  const keys = anchors(query);
  const refs = [...query.matchAll(/\bE([1-9]\d{0,14})\b/g)].slice(0, 8).map(hit => Number(hit[1]));
  const exact = refs.length && owner ? `s.id in (${refs.map(() => "?").join(",")})` : keys.length ? `s.id in (select source_id from knowledge_keys where lookup in (${keys.map(() => "?").join(",")}))` : "";
  const hits: Hit[] = [];
  if (exact) hits.push(...db.all<Hit>(`${select} and ${exact} ${scoped}
    and not exists (select 1 from source_inbox i where i.source_id=s.id and i.inbox_id in (${now}))
    order by s.occurred_at desc,s.id desc limit 32`, ...(refs.length && owner ? refs : keys), ...params, ...ids));
  if (!owner) return hits;
  const current = db.all<Hit>(`${select} and s.id in (select source_id from source_inbox where inbox_id in (${now})) limit 16`, ...ids);
  const related = new Map([...current, ...hits].map(row => [row.mid.toString("hex"), row.mid]));
  for (const mid of [...related.values()].slice(0, 6)) {
    hits.push(...db.all<Hit>(`${select} and m.id in (
      select case when r.matter_id=? then r.related_id else r.matter_id end from matter_relations r
      join source_events s on s.id=r.created_event join knowledge_sources k on k.source_id=s.id
      where (r.matter_id=? or r.related_id=?) and r.revoked_event is null and ${liveSource})
      order by s.occurred_at desc,s.id desc limit 8`, mid, mid, mid));
  }
  if (!exact && query.length >= 2 && query.length <= 120 && !query.includes("://")) {
    hits.push(...db.all<Hit>(`${select} and instr(m.goal,?)>0 order by s.occurred_at desc,s.id desc limit 16`, query));
  }
  return hits;
}

/** 只给候选和核对路径。没有任何批准、派工、通知或确认交付的副作用。 */
export function knowledgeLines(core: Core, turn: Turn, query?: string, limit = 5): string[] {
  const mails = trustedMail(core, turn);
  if (!mails.length || mails.some(mail => mail.who === "other" && !visibleHistory(core, "inbox", mail.id))) return [];
  const request = (query ?? mails.map(m => m.body).join("\n")).trim();
  if (!request) return [];
  const rows = new Map<string, string>(), owner = mails[0].who === "owner";
  const pairs = new Set<string>();
  for (const hit of evidence(core, mails, request)) {
    const key = Buffer.from(hit.mid).toString("hex");
    if (rows.size > 6) break;
    if (rows.has(key) || !visibleMatter(core, hit.mid)) continue;
    rows.set(key, `E${hit.id} ${owner ? brief(hit.goal) : "同来源原件"}${hit.gap ? "（有记录未读全）" : ""}`);
    if (owner && pairs.size < 3) for (const peer of linkCandidates(core, hit.id)) {
      const pair = [peer, hit.id].sort((a,b) => a - b).join(":");
      if (pairs.size >= 3 || pairs.has(pair)) continue;
      pairs.add(pair);
      rows.set("pair" + pair, `E${hit.id} 和 E${peer} 涉及同一链接，可能有关。先核实影响，不能据此认定原因或合并事项。`);
    }
  }
  const first = mails[0];
  if (query && !owner && first.sender && /^[^:]+:.+/.test(first.sender)) {
    const ids = mails.map(row => row.id);
    const past = core.store.all<Mail>(`select * from inbox i where i.who='other' and i.sender=? and i.channel=?
      and i.id<? and instr(i.body,?)>0 and (
        (i.key is null and ? is null and not exists(select 1 from source_inbox where inbox_id=i.id))
        or exists (select 1 from source_inbox prior join source_events s on s.id=prior.source_id
          join knowledge_sources k on k.source_id=s.id join source_inbox active on active.inbox_id=?
          join source_events cur on cur.id=active.source_id where prior.inbox_id=i.id and ${liveSource}
          and cur.unavailable is null and cur.kind='chat' and cur.source=s.source and cur.account_key=s.account_key
          and cur.actor_key=s.actor_key and cur.chat_key=s.chat_key))
      order by i.id desc limit 8`, first.sender, first.channel, Math.min(...ids), request, first.key, first.id);
    for (const row of past) if (visibleHistory(core, "inbox", row.id)) rows.set("mail" + row.id, `#${row.id} ${brief(row.name)}（${brief(row.channel)}）：${brief(row.body)}`.slice(0, 160));
  }
  if (query && request.length >= 2 && !anchors(request).length) {
    const matches = core.store.all<Remembered & { category: MemoryBasis["category"] | null }>(
      `select m.*,b.category from memory m left join memory_basis b on b.memory_id=m.id
      where m.kind in ('owner','fact') and instr(m.text,?)>0 order by m.at desc,m.id desc limit 40`, request);
    for (const row of matches) if (visibleMemory(core.store, row, mails[0]) && visibleHistory(core, "memory", row.id)) {
      const label = row.category ? categoryNames[row.category] : "旧记录";
      rows.set("M" + row.id, `M${row.id} ${label} · ${brief(row.text)}`);
    }
  }
  if (!rows.size) return [];
  const max = Math.min(6, Math.max(1, Math.floor(limit)));
  return ["相关线索，原因待核实。不能据此发信、发布或免回。", ...[...rows.values()].slice(0, max).map(line => "  " + line),
    ...(rows.size > max ? ["  还有记录未列，请缩小查找范围。"] : [])];
}
