import type { Turn } from "../turn.ts";
import type { Core } from "../core.ts";
import { masked } from "./withdrawal.ts";
import { digest } from "./store.ts";

type Reference = { id: number; source: string; account_key: string; native_id: string; fingerprint: Uint8Array | null; invalid: number };
const sources = `select s.id,s.source,s.account_key,s.native_id,k.fingerprint,
  (coalesce(k.conflict,0) or s.unavailable is not null or exists (
    select 1 from source_events x where x.source=s.source and x.account_key=s.account_key and x.kind=s.kind
      and x.native_id=s.native_id and x.id>s.id)) invalid
  from source_events s left join knowledge_sources k on k.source_id=s.id where s.kind='chat' and `;

function readable(core: Core, source: Reference) {
  if (source.invalid) return false;
  const owners = core.packages.filter(p => p.id === source.source && p.matterText);
  if (!owners.length) return !["dingtalk", "feishu-user"].includes(source.source);
  if (owners.length !== 1) return false;
  try {
    const text = owners[0].matterText!(source.source, source.account_key, source.native_id);
    return text !== undefined && (!source.fingerprint || digest(text).equals(source.fingerprint));
  } catch { return false; }
}

// 原话不是逐字标出处的。合批、提炼、拼接后若有任一依据丢失，整段先不带入回合。
function valid(core: Core, select: string, key: number | string | Buffer, used?: Set<number>) {
  const rows = core.store.all<Reference>(sources + select + " limit 129", key);
  if (rows.length > 128 || !rows.every(row => readable(core, row))) return false;
  if (used) for (const row of rows) used.add(row.id);
  return true;
}

type HistoryKind = "inbox" | "memory" | "todos" | "conversation";

// 只保留检索所依赖的原件编号。不能写进 source_inbox，查过资料不等于收到当事人的指令。
export function historyReader(core: Core, turn: Turn) {
  return (table: HistoryKind, id: number) => {
    const used = new Set<number>();
    if (!visibleHistory(core, table, id, used)) return false;
    for (const mail of turn.mails) {
      if (table === "memory") core.store.run("insert or ignore into history_memory(memory_id,reader) values(?,?)", id, mail.id);
      for (const source of used) core.store.run("insert or ignore into history_reads(reader,source_id) values(?,?)", mail.id, source);
    }
    return true;
  };
}

export function visibleHistory(core: Core, table: HistoryKind, id: number, used?: Set<number>): boolean {
  if (masked(core.store, table, id)) return false;
  if (table === "conversation") {
    const turn = core.store.get(`select j.text from conversation c join journal j on c.turn=j.turn
      where c.id=? and j.kind='turn' limit 1`, id);
    const original = String(turn?.text ?? "").match(/^(?:#\d+\s*)+/)?.[0];
    return !original || original.trim().split(/\s+/).every(ref => visibleHistory(core, "inbox", Number(ref.slice(1)), used));
  }
  if (table === "memory") {
    const basis = core.store.get("select inbox_id,removed_at from memory_basis where memory_id=?", id);
    if (!basis) return true;
    if (basis.removed_at != null) return false;
    if (basis.inbox_id == null) return true;
    if (!core.store.get("select 1 from inbox where id=?", basis.inbox_id)) return false;
    return visibleHistory(core, "inbox", basis.inbox_id, used);
  }
  if (table === "todos") return valid(core, `s.id in (select e.source_id from matter_events e join matter_links l
    on l.matter_id=e.matter_id where l.entity_type='todo' and l.entity_id=?)`, String(id), used);
  return valid(core, "s.id in (select source_id from source_inbox where inbox_id=?)", id, used)
    && valid(core, "s.id in (select source_id from history_reads where reader=?)", id, used);
}

export function visibleMatter(core: Core, mid: Buffer) {
  return valid(core, "s.id in (select source_id from matter_events where matter_id=?)", mid);
}

// 两个原件出现相同链接只够做关联候选。限定当前账号及具体链接，单独核实两端读权。
// 仅主人查询和内部复查能看见这对编号。不向外部来信透露另一条消息的存在，更不自动合并责任。
export function linkCandidates(core: Core, id: number) {
  const matches = core.store.all<Reference>(sources + `s.id in (
    select other.source_id from knowledge_keys one
    join knowledge_keys other on other.lookup=one.lookup and other.kind in ('link','mention')
    join source_events original on original.id=one.source_id
    join source_events peer on peer.id=other.source_id
    where one.source_id=? and one.kind='link'
      and peer.source=original.source and peer.account_key=original.account_key
      and peer.origin in ('owner','other') and original.origin in ('owner','other') and peer.actor_key<>original.actor_key
      and peer.actor_key not like 'name:%' and original.actor_key not like 'name:%'
      and peer.analysis!='ignored' and peer.native_id<>original.native_id
    order by other.source_id desc limit 12
  ) order by s.occurred_at desc limit 12`, id);
  return matches.filter(row => readable(core, row)).slice(0, 3).map(row => row.id);
}
