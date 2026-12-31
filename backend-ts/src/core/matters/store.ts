import { createHash } from "node:crypto";
import type { Store } from "../db.ts";
import { MATTER_VERSION, type Fact, type SourceOffset } from "./contracts.ts";

// 独立迁移号，不占用主库 user_version。备份会按 rowid 遍历并脱敏所有 TEXT 列。
const SOURCE_COLUMNS = `(
  id integer primary key,
  source text not null, account_key text not null, kind text not null,
  native_id text not null check(length(trim(native_id))>0), revision text not null,
  actor_key text not null, chat_key text, origin text not null, direction text, recipient_key text,
  occurred_at integer not null, received_at integer not null, ref text not null,
  unavailable text, analysis text not null default 'pending' check(analysis in ('pending','attached','ignored')),
  event_key blob not null unique, identity_key blob not null
)`;
const OFFSET_COLUMNS = `(
  source text not null, account_key text not null, object_key text not null,
  cursor text, covered_through integer, gap text,
  stream_key blob primary key not null, position_key blob not null
)`;
const LINK_COLUMNS = `(
  matter_id text not null references matters(id), entity_type text not null, entity_id text not null,
  role text not null, from_rev integer not null, to_rev integer check(to_rev>=from_rev),
  entity_key blob not null, primary key(matter_id, entity_key, role, from_rev)
)`;
const SCHEMA = `
create table if not exists source_events ${SOURCE_COLUMNS};
create index if not exists source_chat_time on source_events(source, account_key, chat_key, occurred_at, id);
create index if not exists source_actor_time on source_events(source, account_key, actor_key, occurred_at, id);
create index if not exists source_pending on source_events(analysis, id) where analysis='pending';
create table if not exists source_inbox (
  source_id integer not null references source_events(id), inbox_id integer not null references inbox(id),
  primary key(source_id, inbox_id)
);
create index if not exists source_inbox_reverse on source_inbox(inbox_id, source_id);
create table if not exists source_offsets ${OFFSET_COLUMNS};
create table if not exists matters (
  id text primary key not null, goal text not null, rev integer not null default 1 check(rev>0),
  state text not null default 'open' check(state in ('open','paused','closed','cancelled')),
  last_seq integer not null default 0, decided_seq integer not null default 0 check(decided_seq between 0 and last_seq),
  next_ref text, next_at integer, updated_at integer not null
);
create index if not exists matters_due on matters(state, next_at);
create table if not exists matter_events (
  matter_id text not null references matters(id), seq integer not null check(seq>0),
  source_id integer not null references source_events(id), kind text not null,
  basis_ref text not null, segment_id text, scope_rev integer,
  status text not null default 'pending' check(status in ('pending','processed','superseded')),
  primary key(matter_id, seq), unique(matter_id, source_id)
);
create index if not exists matter_event_source on matter_events(source_id, matter_id);
create index if not exists matter_pending on matter_events(matter_id, status, seq);
create table if not exists matter_intents (
  id integer primary key, matter_id text not null references matters(id), rev integer not null,
  operation text not null, proposer_key text not null, source_id integer not null references source_events(id),
  segment_id text, before_scope text, after_scope text
);
create index if not exists matter_intent_history on matter_intents(matter_id, rev, id);
create table if not exists matter_links ${LINK_COLUMNS};
create index if not exists matter_link_reverse on matter_links(entity_key, matter_id);
create unique index if not exists matter_attempt_owner on matter_links(entity_key) where entity_type='attempt' and role='owner';
create table if not exists matter_obligations (
  matter_id text not null references matters(id), id text not null,
  request_id integer not null references source_events(id), segment_id text,
  beneficiary_key text not null, deliverable_key text not null, deliverable text not null,
  due_at integer, due_words text, responsible_key text not null, progress text not null,
  conclusion text, evidence_refs text not null default '[]',
  primary key(matter_id, id), unique(matter_id, request_id, beneficiary_key, deliverable_key)
);
create index if not exists matter_obligation_due on matter_obligations(beneficiary_key, progress, due_at);
create table if not exists matter_relations (
  id integer primary key, matter_id text not null references matters(id), related_id text not null references matters(id),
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
      actor_key,chat_key,origin,direction,recipient_key,occurred_at,received_at,ref,unavailable,analysis,?,?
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

export function createMatterStore(db: Store): void {
  db.tx(() => {
    db.sqlite.run("create table if not exists matter_schema (id integer primary key check(id=1), version integer not null)");
    const version = db.get("select version from matter_schema where id=1")?.version;
    if (version !== undefined && version !== 1 && version !== 2 && version !== 3) throw new Error("当前程序不认识这版事项库");
    if (version === 1 || version === 2) {
      const exists = (name: string) => db.get("select 1 from sqlite_master where type='table' and name=?", name);
      if (version === 1 && exists("source_events")) migrateSources(db);
      if (exists("source_offsets")) migrateOffsets(db);
      if (exists("matter_links")) migrateLinks(db);
    }
    // 早期库可能只有部分表，或已被标记为 v2。所有路径都补齐缺表和索引后才登记版本。
    db.sqlite.run(SCHEMA);
    if (version === undefined) db.run("insert into matter_schema values(1,3)");
    else if (version !== 3) db.run("update matter_schema set version=3 where id=1");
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

function advance(db: Store, { previous, next }: OffsetChange) {
  const { source, accountKey, objectKey, cursor, coveredThrough, gap } = next;
  required(source, accountKey, objectKey);
  const stream = digest(source, accountKey, objectKey);
  const saved = db.get("select position_key,covered_through from source_offsets where stream_key=?", stream);
  const matches = (offset: SourceOffset | null) => offset === null ? !saved
    : offset.source === source && offset.accountKey === accountKey && offset.objectKey === objectKey
      && !!saved && saved.covered_through === offset.coveredThrough && digest(offset.cursor, offset.gap).equals(saved.position_key);
  if (matches(next)) return;
  if (!matches(previous) || (saved?.covered_through != null && (coveredThrough === null || coveredThrough < saved.covered_through))) {
    throw new Error("来源进度已变化，请按最新位置重读");
  }
  db.run(`insert into source_offsets(source,account_key,object_key,cursor,covered_through,gap,stream_key,position_key)
    values(?,?,?,?,?,?,?,?) on conflict(stream_key) do update set
    cursor=excluded.cursor, covered_through=excluded.covered_through, gap=excluded.gap, position_key=excluded.position_key`,
    source, accountKey, objectKey, cursor, coveredThrough, gap, stream, digest(cursor, gap));
}

function sourceId(db: Store, fact: Fact) {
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
  const prior = db.get("select id,identity_key from source_events where event_key=?", event_key);
  if (prior) {
    if (!identity_key.equals(prior.identity_key)) throw new Error("同一来源的身份或原件引用不一致");
    return Number(prior.id);
  }
  return db.insert("source_events", {
    ...fields, event_key, identity_key, occurred_at: occurredAt, received_at: receivedAt, unavailable: fact.unavailable,
  });
}

function attach(db: Store, matter: NonNullable<ReceiveOptions["matter"]>, id: number, fact: Fact) {
  required(matter.id, matter.goal);
  db.run("insert into matters(id,goal,updated_at) values(?,?,?) on conflict(id) do nothing", matter.id, matter.goal, fact.receivedAt);
  const inserted = db.run(`insert into matter_events(matter_id,seq,source_id,kind,basis_ref,scope_rev)
    select m.id,m.last_seq+1,s.id,s.kind,s.ref,? from matters m join source_events s on s.id=? where m.id=?
    on conflict(matter_id,source_id) do nothing`, "rev" in fact ? fact.rev : null, id, matter.id);
  if (!inserted) return;
  db.run("update matters set last_seq=last_seq+1, updated_at=max(updated_at,?) where id=?", fact.receivedAt, matter.id);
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
    for (const mail of inboxIds ?? []) {
      if (!db.get("select 1 from inbox where id=?", mail)) throw new Error("找不到对应的信");
    }
    const ids = facts.map(fact => {
      if (offset && (fact.source !== offset.next.source || fact.accountKey !== offset.next.accountKey)) {
        throw new Error("这批事件与游标不属于同一来源账号");
      }
      const id = sourceId(db, fact);
      for (const mail of inboxIds ?? []) {
        db.run("insert into source_inbox values(?,?) on conflict(source_id,inbox_id) do nothing", id, mail);
      }
      if (matter) attach(db, matter, id, fact);
      return id;
    });
    if (offset) advance(db, offset);
    return ids;
  }).immediate();
}

type Link = { type: string; entityId: string; role: string; fromRev: number };
/** entityId 由调用方按命名空间编码，会话需含节点、provider、session 与 turn。 */
export function linkMatter(db: Store, matterId: string, link: Link) {
  required(matterId, link.type, link.entityId, link.role);
  db.tx(() => {
    if (!db.get("select 1 from matters where id=?", matterId)) throw new Error("找不到要关联的事项");
    db.run(`insert into matter_links(matter_id,entity_type,entity_id,role,from_rev,entity_key) values(?,?,?,?,?,?)
      on conflict(matter_id,entity_key,role,from_rev) do nothing`,
      matterId, link.type, link.entityId, link.role, link.fromRev, digest(link.type, link.entityId));
  });
}
