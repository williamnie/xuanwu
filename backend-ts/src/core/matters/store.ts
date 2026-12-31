import { indexMatterEvidence } from "../knowledge/store.ts";
import { createHash } from "node:crypto";
import type { Store } from "../db.ts";
import { MATTER_VERSION, type Fact, type SourceOffset, type Stream } from "./contracts.ts";

// 独立迁移号，不占用主库 user_version。备份会按 rowid 遍历并脱敏所有 TEXT 列。
const SOURCE_COLUMNS = `(
  id integer primary key,
  source text not null, account_key text not null, kind text not null,
  native_id text not null check(length(trim(native_id))>0), revision text not null,
  actor_key text not null, chat_key text, origin text not null, direction text, recipient_key text,
  occurred_at integer not null, received_at integer not null, ref text not null,
  unavailable text, analysis text not null default 'pending' check(analysis in ('pending','attached','ignored')),
  event_key blob not null unique, identity_key blob not null, scope_rev integer
)`;
const OFFSET_COLUMNS = `(
  source text not null, account_key text not null, object_key text not null,
  cursor text, covered_through integer, gap text,
  stream_key blob primary key not null, position_key blob not null
)`;
const LINK_COLUMNS = `(
  matter_id blob not null references matters(id), entity_type text not null, entity_id text not null,
  role text not null, from_rev integer not null, to_rev integer check(to_rev>=from_rev),
  entity_key blob not null, primary key(matter_id, entity_key, role, from_rev)
)`;
const canonicalPrefix = "matter:v1:";
const OBLIGATIONS = `create table if not exists matter_obligations (
  matter_id blob not null references matters(id), id text not null,
  request_id integer not null references source_events(id), segment_id text,
  beneficiary_key text not null, deliverable_key text not null, deliverable text not null,
  due_at integer, due_words text, responsible_key text not null, progress text not null,
  conclusion text, evidence_refs text not null default '[]',
  primary key(matter_id, id)
);
create unique index if not exists matter_obligation_scope on matter_obligations(
    matter_id,request_id,segment_id is null,ifnull(segment_id,''),beneficiary_key,deliverable_key);
create index if not exists matter_obligation_due on matter_obligations(beneficiary_key, progress, due_at);
`;
const SCHEMA = `
create table if not exists matter_recovery (area text primary key not null);
create table if not exists source_events ${SOURCE_COLUMNS};
create index if not exists source_chat_time on source_events(source, account_key, chat_key, occurred_at, id);
create index if not exists source_actor_time on source_events(source, account_key, actor_key, occurred_at, id);
create index if not exists source_pending on source_events(analysis, id) where analysis='pending';
-- 只留分句位置、引用和程序核实的结果，聊天正文仍由原渠道保管。
create table if not exists source_parts (
  source_id integer primary key references source_events(id), segments text, reply_to text
);
create table if not exists matter_proofs (
  source_id integer primary key references source_events(id), fact text not null
);
create table if not exists matter_takeovers (
  ref text not null references matter_outbox(ref), obligation_id text not null,
  progress text not null, conclusion text, primary key(ref,obligation_id)
);
create table if not exists unknown_checks (
  action_id integer primary key references grants(id), attempts integer not null,
  due integer not null, asked integer not null default 0
);
create table if not exists matter_holds (
  grant_id integer not null references grants(id), source_id integer not null references source_events(id),
  matter_id blob not null references matters(id), primary key(grant_id,matter_id)
);
create index if not exists source_recipient_time on source_events(source,account_key,recipient_key,occurred_at,id)
  where origin='owner' and direction='outgoing';
create table if not exists source_inbox (
  source_id integer not null references source_events(id), inbox_id integer not null references inbox(id),
  primary key(source_id, inbox_id)
);
create index if not exists source_inbox_reverse on source_inbox(inbox_id, source_id);
create table if not exists source_offsets ${OFFSET_COLUMNS};
create table if not exists matters (
  id blob primary key not null, goal text not null, rev integer not null default 1 check(rev>0),
  state text not null default 'open' check(state in ('open','paused','closed','cancelled')),
  last_seq integer not null default 0, decided_seq integer not null default 0 check(decided_seq between 0 and last_seq),
  next_ref text, next_at integer, updated_at integer not null
);
create index if not exists matters_due on matters(state, next_at);
create table if not exists matter_delivery_targets (
  matter_id blob not null references matters(id), obligation_id text not null, target_json text not null,
  primary key(matter_id,obligation_id));
create table if not exists matter_decisions (
  ref text primary key, matter_id blob not null references matters(id), rev integer not null, seq integer not null,
  next_kind text not null, reason text not null, action_refs text not null);
create table if not exists matter_outbox (
  ref text primary key, matter_id blob not null references matters(id), rev integer not null, seq integer not null,
  purpose text not null, state text not null);
create index if not exists matter_outbox_state on matter_outbox(matter_id,state);
create table if not exists matter_sends (
  grant_id integer primary key references grants(id), ref text not null unique references matter_outbox(ref),
  fingerprint text not null, plan text not null);
-- 在视图中编码，避免虚拟生成列影响只读连接的 VACUUM INTO。
create view if not exists matter_refs as
  select '${canonicalPrefix}' || lower(hex(id)) as canonical_id, goal, rev, state, last_seq, decided_seq, next_ref, next_at, updated_at
  from matters where typeof(id)='blob' and length(id)=32;
create table if not exists matter_events (
  matter_id blob not null references matters(id), seq integer not null check(seq>0),
  source_id integer not null references source_events(id), kind text not null,
  basis_ref text not null, segment_id text, scope_rev integer,
  status text not null default 'pending' check(status in ('pending','processed','superseded')),
  primary key(matter_id, seq), unique(matter_id, source_id)
);
create index if not exists matter_event_source on matter_events(source_id, matter_id);
create index if not exists matter_pending on matter_events(matter_id, status, seq);
create table if not exists matter_intents (
  id integer primary key, matter_id blob not null references matters(id), rev integer not null,
  operation text not null, proposer_key text not null, source_id integer not null references source_events(id),
  segment_id text, before_scope text, after_scope text
);
create index if not exists matter_intent_history on matter_intents(matter_id, rev, id);
create table if not exists matter_links ${LINK_COLUMNS};
create index if not exists matter_link_reverse on matter_links(entity_key, matter_id);
create unique index if not exists matter_attempt_owner on matter_links(entity_key) where entity_type='attempt' and role='owner';
${OBLIGATIONS}
create table if not exists matter_relations (
  id integer primary key, matter_id blob not null references matters(id), related_id blob not null references matters(id),
  relation text not null, basis_ref text not null, created_event integer not null references source_events(id),
  revoked_event integer references source_events(id), check(matter_id<>related_id),
  unique(matter_id, related_id, relation, created_event)
);
create index if not exists matter_relation_reverse on matter_relations(related_id, matter_id);
`;

// 五元组和身份、引用分别核对。只保留不可逆的二进制摘要作为索引和校验依据，
// 原字段仍按备份规则脱敏。JSON 数组保留字段边界，避免不透明编号里的分隔符造成歧义。
function digest(...fields: (string | null)[]) {
  return createHash("sha256").update(JSON.stringify(fields)).digest();
}

type SourceFields = {
  source: string; account_key: string; kind: string; native_id: string; revision: string;
  actor_key: string; chat_key: string | null; origin: string; direction: string | null; recipient_key: string | null; ref: string;
};

function keys(row: SourceFields) {
  return {
    event_key: digest(row.source, row.account_key, row.kind, row.native_id, row.revision),
    identity_key: digest(row.actor_key, row.chat_key, row.origin, row.direction, row.recipient_key, row.ref),
  };
}

// v1 的表内 UNIQUE 不能直接移除。事务内只替换来源表，逐行保留原 id，子表的引用不变。
function migrateSources(db: Store) {
  db.sqlite.run(`create table source_events_v2 ${SOURCE_COLUMNS}`);
  const rows = db.sqlite.query<SourceFields & { source_id: string }, []>(
    "select *,cast(id as text) as source_id from source_events");
  for (const row of rows.iterate()) {
    const { event_key, identity_key } = keys(row);
    const copied = db.run(`insert into source_events_v2 select id,source,account_key,kind,native_id,revision,
      actor_key,chat_key,origin,direction,recipient_key,occurred_at,received_at,ref,unavailable,analysis,?,?,null
      from source_events where id=?`, event_key, identity_key, row.source_id);
    if (copied !== 1) throw new Error("事项来源记录未能完整迁移");
  }
  db.sqlite.run("drop table source_events; alter table source_events_v2 rename to source_events");
}

// 旧库的明文主键会在备份时被改写，甚至多个原值都变成“已隐藏”。
// 在仍能看到原值时计算摘要，保留原行号和明文列供备份正常脱敏。
function migrateOffsets(db: Store) {
  db.sqlite.run(`create table source_offsets_v3 ${OFFSET_COLUMNS}`);
  type Row = { id: string; source: string; account_key: string; object_key: string; cursor: string | null; gap: string | null };
  const rows = db.sqlite.query<Row, []>("select cast(rowid as text) as id,* from source_offsets");
  for (const row of rows.iterate()) {
    const copied = db.run(`insert into source_offsets_v3(rowid,source,account_key,object_key,cursor,covered_through,gap,stream_key,position_key)
      select rowid,source,account_key,object_key,cursor,covered_through,gap,?,? from source_offsets where rowid=?`,
      digest(row.source, row.account_key, row.object_key), digest(row.cursor, row.gap), row.id);
    if (copied !== 1) throw new Error("来源进度未能完整迁移");
  }
  db.sqlite.run("drop table source_offsets; alter table source_offsets_v3 rename to source_offsets");
}

function migrateLinks(db: Store) {
  db.sqlite.run(`create table matter_links_v3 ${LINK_COLUMNS}`);
  type Row = { id: string; entity_type: string; entity_id: string };
  const rows = db.sqlite.query<Row, []>("select cast(rowid as text) as id,entity_type,entity_id from matter_links");
  for (const row of rows.iterate()) {
    const copied = db.run(`insert into matter_links_v3(rowid,matter_id,entity_type,entity_id,role,from_rev,to_rev,entity_key)
      select rowid,matter_id,entity_type,entity_id,role,from_rev,to_rev,? from matter_links where rowid=?`,
      digest(row.entity_type, row.entity_id), row.id);
    if (copied !== 1) throw new Error("事项关联未能完整迁移");
  }
  db.sqlite.run("drop table matter_links; alter table matter_links_v3 rename to matter_links");
}

// 冷启动可直接读取 matter_refs.canonical_id 作为合同中的 matterId。它只编码已有的二进制键，
// 不保存外部原编号。旧入口仍按原规则散列，不能把读回的规范编号再散列一次。
function canonicalKey(id: string) {
  if (!id.startsWith(canonicalPrefix)) return;
  const hex = id.slice(canonicalPrefix.length);
  if (/^[0-9a-f]{64}$/.test(hex)) return Buffer.from(hex, "hex");
}

export function matterKey(id: string) {
  required(id);
  return canonicalKey(id) ?? digest("matter", id);
}

function resolveMatter(db: Store, id: string) {
  required(id);
  const key = canonicalKey(id);
  if (!key) return digest("matter", id);
  // 老编号是不透明字符串，也可能碰巧长得像规范编号。两者都命中时拒绝猜归属。
  const legacy = digest("matter", id);
  const existed = db.get("select 1 from matters where id=?", legacy);
  if (db.get("select 1 from matters where id=?", key)) {
    if (existed) throw new Error("事项编号有歧义，请核实原件");
    return key;
  }
  if (existed) return legacy;
  throw new Error("找不到规范编号对应的事项");
}

const hidden = (value: string | null) => !!value?.includes("[已隐藏]");
type Area = "matter" | "source" | "stream" | "link";
function checkRecovery(db: Store, area: Area) {
  if (db.get("select 1 from matter_recovery where area=?", area)) {
    throw new Error("旧备份缺少可核对的身份，请用原库重新生成备份后再写入");
  }
}

// 老备份可能只留下脱敏占位符。若摘要也是占位符算出的，就没有可信身份。
// 隔离这一类影子写入，不能把占位符当原件，更不能释放旧尝试的归属。旧收件与派单不受影响。
function guardLegacyIdentities(db: Store) {
  const block = (area: Area) => db.run("insert or ignore into matter_recovery(area) values(?)", area);
  for (const row of db.sqlite.query<SourceFields & { event_key: Uint8Array; identity_key: Uint8Array }, []>(`
    select * from source_events where instr(source,'[已隐藏]') or instr(account_key,'[已隐藏]')
      or instr(native_id,'[已隐藏]') or instr(revision,'[已隐藏]') or instr(actor_key,'[已隐藏]')
      or instr(chat_key,'[已隐藏]') or instr(recipient_key,'[已隐藏]') or instr(ref,'[已隐藏]')`).iterate()) {
    const { event_key, identity_key } = keys(row);
    const lostKey = [row.source, row.account_key, row.native_id, row.revision].some(hidden) && event_key.equals(row.event_key);
    const lostIdentity = [row.actor_key, row.chat_key, row.recipient_key, row.ref].some(hidden) && identity_key.equals(row.identity_key);
    if (lostKey || lostIdentity) { block("source"); break; }
  }
  type LegacyStream = { source: string; account_key: string; object_key: string; stream_key: Uint8Array };
  for (const row of db.sqlite.query<LegacyStream, []>(`select * from source_offsets where instr(source,'[已隐藏]')
    or instr(account_key,'[已隐藏]') or instr(object_key,'[已隐藏]')`).iterate()) {
    if (digest(row.source, row.account_key, row.object_key).equals(row.stream_key)) { block("stream"); break; }
  }
  type LegacyLink = { entity_type: string; entity_id: string; entity_key: Uint8Array };
  for (const row of db.sqlite.query<LegacyLink, []>(`select * from matter_links
    where instr(entity_type,'[已隐藏]') or instr(entity_id,'[已隐藏]')`).iterate()) {
    if (digest(row.entity_type, row.entity_id).equals(row.entity_key)) { block("link"); break; }
  }
  if (db.get("select 1 from matters where typeof(id)='text' and instr(id,'[已隐藏]')")) block("matter");
}

function migrateMatterIds(db: Store) {
  // 只处理旧文本键，避免把已迁移的摘要再次编码。更新父表和所有引用在同一事务内完成。
  db.sqlite.run("pragma defer_foreign_keys=on");
  for (const [table, column] of [
    ["matters", "id"], ["matter_events", "matter_id"], ["matter_intents", "matter_id"],
    ["matter_links", "matter_id"], ["matter_obligations", "matter_id"],
    ["matter_relations", "matter_id"], ["matter_relations", "related_id"],
  ]) {
    const rows = db.sqlite.query<{ rid: string; value: string }, []>(
      `select cast(rowid as text) rid,${column} value from ${table} not indexed where typeof(${column})='text'`);
    for (const row of rows.iterate()) {
      db.run(`update ${table} set ${column}=? where rowid=?`, digest("matter", row.value), row.rid);
    }
  }
}

function migrateScope(db: Store) {
  if (!db.get("select 1 from pragma_table_info('source_events') where name='scope_rev'")) {
    db.sqlite.run("alter table source_events add column scope_rev integer");
  }
  // v3 关联时才记版本，v4 又可能从这份关联回填。两者都没有留下能区分首次采集的来源标志。
  // 原值只供追溯。空范围不能靠重投补齐，已判断的关联退回待核实，不能越过它推进已读线。
  for (const table of ["source_events", "matter_events"]) {
    if (!db.get("select 1 from pragma_table_info(?) where name='legacy_scope_rev'", table)) {
      db.sqlite.run(`alter table ${table} add column legacy_scope_rev integer`);
    }
  }
  db.sqlite.run(`
    update source_events set legacy_scope_rev=scope_rev, scope_rev=null
      where kind in ('delivery','draft','receipt');
    update matter_events set legacy_scope_rev=scope_rev, scope_rev=null,
      status=case when status='processed' then 'pending' else status end
      where kind in ('delivery','draft','receipt');
    update matters set decided_seq=min(decided_seq,coalesce((
      select min(seq)-1 from matter_events where matter_id=matters.id
        and status='pending' and kind in ('delivery','draft','receipt')
    ),decided_seq)) where decided_seq>0;
  `);
}

export function createMatterStore(db: Store): void {
  db.tx(() => {
    db.sqlite.run("create table if not exists matter_schema (id integer primary key check(id=1), version integer not null)");
    const version = db.get("select version from matter_schema where id=1")?.version;
    if (version !== undefined && version !== 1 && version !== 2 && version !== 3 && version !== 4 && version !== 5 && version !== 6) throw new Error("当前程序不认识这版事项库");
    if (version === 1 || version === 2) {
      const exists = (name: string) => db.get("select 1 from sqlite_master where type='table' and name=?", name);
      if (version === 1 && exists("source_events")) migrateSources(db);
      if (exists("source_offsets")) migrateOffsets(db);
      if (exists("matter_links")) migrateLinks(db);
    }
    // 早期库可能只有部分表，或已被标记为 v2。所有路径都补齐缺表和索引后才登记版本。
    db.sqlite.run(SCHEMA);
    if (version !== 5 && version !== 6) {
      if (version !== 4) {
        guardLegacyIdentities(db);
        migrateMatterIds(db);
      }
      migrateScope(db);
    }
    if (version !== 6) {
      // 旧 UNIQUE 是表约束，另加索引无法让两项不同分句并存。保留原始行号及历史空分句。
      if (version !== undefined) db.sqlite.run(`
        alter table matter_obligations rename to old_matter_obligations;
        drop index if exists matter_obligation_due;
        drop index if exists matter_obligation_scope;
        ${OBLIGATIONS}
        insert into matter_obligations(rowid,matter_id,id,request_id,segment_id,beneficiary_key,deliverable_key,deliverable,
          due_at,due_words,responsible_key,progress,conclusion,evidence_refs)
          select rowid,matter_id,id,request_id,segment_id,beneficiary_key,deliverable_key,deliverable,
            due_at,due_words,responsible_key,progress,conclusion,evidence_refs from old_matter_obligations;
        drop table old_matter_obligations;
      `);
      db.run("insert into matter_schema values(1,6) on conflict(id) do update set version=6");
    }
  });
}

type OffsetChange = { previous: SourceOffset | null; next: SourceOffset };
type ReceiveOptions = {
  offset?: OffsetChange;
  inboxIds?: readonly number[]; // 这批原件共同对应的信，不同合批分开传
  matter?: { id: string; goal: string }; // 仅限已明确归属的影子样本，已存在时不覆盖目标
};

function required(...values: string[]) {
  if (values.some(value => !value?.trim())) throw new Error("缺少稳定来源或编号，等核实后再记");
}

function savedOffset(db: Store, stream: Buffer) {
  checkRecovery(db, "stream");
  return db.get<{ cursor: string | null; gap: string | null; covered_through: number | null; position_key: Uint8Array }>(
    "select cursor,gap,position_key,covered_through from source_offsets where stream_key=?", stream);
}

/** null 表示必须从来源起点重扫。来源键由渠道提供，绝不拿备份里脱敏后的文本当游标。 */
export function readSourceOffset(db: Store, { source, accountKey, objectKey }: Stream): SourceOffset | null {
  required(source, accountKey, objectKey);
  const saved = savedOffset(db, digest(source, accountKey, objectKey));
  if (!saved || hidden(saved.cursor) || hidden(saved.gap)) return null;
  return { source, accountKey, objectKey, cursor: saved.cursor, coveredThrough: saved.covered_through, gap: saved.gap };
}

function advance(db: Store, { previous, next }: OffsetChange) {
  const { source, accountKey, objectKey, cursor, coveredThrough, gap } = next;
  required(source, accountKey, objectKey);
  if (previous && (previous.source !== source || previous.accountKey !== accountKey || previous.objectKey !== objectKey)) {
    throw new Error("前后游标不属于同一来源、账号和对象");
  }
  if (hidden(cursor) || hidden(gap) || (previous && (hidden(previous.cursor) || hidden(previous.gap)))) {
    throw new Error("游标已脱敏，请从来源起点重扫");
  }
  const stream = digest(source, accountKey, objectKey);
  const saved = savedOffset(db, stream);
  const matches = (offset: SourceOffset) => !!saved && saved.covered_through === offset.coveredThrough
    && digest(offset.cursor, offset.gap).equals(saved.position_key);
  // 只允许在进度确实不可读时用首次扫描重建。首批和新进度一起提交，途中失败仍可从头再读。
  const rescan = previous === null && saved && (hidden(saved.cursor) || hidden(saved.gap));
  if (!rescan && matches(next)) return;
  if (!rescan && ((previous === null ? !!saved : !matches(previous))
    || (saved?.covered_through != null && (coveredThrough === null || coveredThrough < saved.covered_through)))) {
    throw new Error("来源进度已变化，请按最新位置重读");
  }
  db.run(`insert into source_offsets(source,account_key,object_key,cursor,covered_through,gap,stream_key,position_key)
    values(?,?,?,?,?,?,?,?) on conflict(stream_key) do update set
    cursor=excluded.cursor, covered_through=excluded.covered_through, gap=excluded.gap, position_key=excluded.position_key`,
    source, accountKey, objectKey, cursor, coveredThrough, gap, stream, digest(cursor, gap));
}

function receiveSource(db: Store, fact: Fact) {
  const { v, source, accountKey, kind, nativeId, revision, actorKey, chatKey, origin, occurredAt, receivedAt, ref } = fact;
  if (v !== MATTER_VERSION) throw new Error("不认识这版事件");
  required(source, accountKey, kind, nativeId, revision, actorKey, ref);
  if (kind === "chat") required(chatKey);
  // 白名单落库，原文、附件、回执和授权仍由各自来源保管。
  const fields = {
    source, account_key: accountKey, kind, native_id: nativeId, revision, actor_key: actorKey, chat_key: chatKey,
    origin, direction: kind === "chat" ? fact.direction : null, recipient_key: kind === "chat" ? fact.recipientKey : null, ref,
  };
  const { event_key, identity_key } = keys(fields);
  const scoped = kind === "delivery" || kind === "draft" || kind === "receipt";
  const scope = scoped ? fact.rev : null;
  if (scoped && (scope === null || !Number.isSafeInteger(scope) || scope < 1)) {
    throw new Error("缺少可信的事项范围版本");
  }
  const prior = db.get("select id,identity_key,scope_rev from source_events where event_key=?", event_key);
  if (prior) {
    if (!identity_key.equals(prior.identity_key)) throw new Error("同一来源的身份或原件引用不一致");
    // 迁移隔离的旧交付、草稿和回执只认原件。重扫不能补写可信版本或增加归属。
    if (scoped && prior.scope_rev === null) return { id: Number(prior.id), dedupOnly: true };
    if (prior.scope_rev !== scope) throw new Error("原件的事项版本不一致或无法核实");
    return { id: Number(prior.id), dedupOnly: false };
  }
  const id = db.insert("source_events", {
    ...fields, event_key, identity_key, scope_rev: scope, occurred_at: occurredAt, received_at: receivedAt, unavailable: fact.unavailable,
  });
  return { id, dedupOnly: false };
}

function attach(db: Store, matter: NonNullable<ReceiveOptions["matter"]>, id: number, fact: Fact) {
  required(matter.id, matter.goal);
  const key = resolveMatter(db, matter.id);
  db.run("insert into matters(id,goal,updated_at) values(?,?,?) on conflict(id) do nothing", key, matter.goal, fact.receivedAt);
  const inserted = db.run(`insert into matter_events(matter_id,seq,source_id,kind,basis_ref,scope_rev)
    select m.id,m.last_seq+1,s.id,s.kind,s.ref,s.scope_rev from matters m join source_events s on s.id=? where m.id=?
    on conflict(matter_id,source_id) do nothing`, id, key);
  if (!inserted) return;
  db.run("update matters set last_seq=last_seq+1, updated_at=max(updated_at,?) where id=?", fact.receivedAt, key);
  db.run("update source_events set analysis='attached' where id=?", id);
}

/**
 * 仅供显式调用。输入是经过来源核对的有序事实。先保存事实与待分析关系，最后比较并推进游标。
 * 返回与输入一一对应的稳定主库编号。任一冲突抛错，整批回滚。未归属时由 source_events 排队，
 * 归属后由各事项独立处理 matter_events。这里不作决定，也不触发 Gate。
 */
export function recordFacts(db: Store, facts: readonly Fact[], { matter, inboxIds, offset }: ReceiveOptions = {}): number[] {
  // Store.tx 嵌套时复用外层事务。这里让 Bun 在已有事务内建立保存点，外层捕获异常也不会留下半批。
  return db.sqlite.transaction(() => {
    checkRecovery(db, "source");
    if (matter) checkRecovery(db, "matter");
    for (const mail of inboxIds ?? []) {
      if (!db.get("select 1 from inbox where id=?", mail)) throw new Error("找不到对应的信");
    }
    const ids = facts.map(fact => {
      if (offset && (fact.source !== offset.next.source || fact.accountKey !== offset.next.accountKey)) {
        throw new Error("这批事件与游标不属于同一来源账号");
      }
      const { id, dedupOnly } = receiveSource(db, fact);
      if (dedupOnly) return id;
      if (fact.kind === "chat" && (fact.segments || fact.replyTo)) {
        let start = 0;
        const parts = fact.segments?.map(part => {
          const begin = fact.text.indexOf(part.text, start), end = begin + part.text.length;
          if (begin >= 0) start = end;
          return [part.id, begin, end];
        });
        db.run("insert or ignore into source_parts values(?,?,?)", id, parts ? JSON.stringify(parts) : null,
          fact.replyTo ? JSON.stringify(fact.replyTo) : null);
      }
      if (fact.kind === "delivery" || fact.kind === "receipt") {
        db.run("insert or ignore into matter_proofs values(?,?)", id, JSON.stringify(fact));
      }
      for (const mail of inboxIds ?? []) {
        db.run("insert into source_inbox values(?,?) on conflict(source_id,inbox_id) do nothing", id, mail);
      }
      if (matter) attach(db, matter, id, fact);
      return id;
    });
    indexMatterEvidence(db, ids, facts);
    if (offset) advance(db, offset);
    return ids;
  }).immediate();
}

type Link = { type: string; entityId: string; role: string; fromRev: number };
/** entityId 由调用方按命名空间编码，会话需含节点、provider、session 与 turn。 */
export function linkMatter(db: Store, matterId: string, link: Link) {
  required(matterId, link.type, link.entityId, link.role);
  db.tx(() => {
    checkRecovery(db, "matter");
    checkRecovery(db, "link");
    const key = resolveMatter(db, matterId);
    if (!db.get("select 1 from matters where id=?", key)) throw new Error("找不到要关联的事项");
    db.run(`insert into matter_links(matter_id,entity_type,entity_id,role,from_rev,entity_key) values(?,?,?,?,?,?)
      on conflict(matter_id,entity_key,role,from_rev) do nothing`,
      key, link.type, link.entityId, link.role, link.fromRev, digest(link.type, link.entityId));
  });
}
