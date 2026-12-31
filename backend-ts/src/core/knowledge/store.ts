import { changedVisibility, createWithdrawalStore } from "./withdrawal.ts";
import { createHash } from "node:crypto";
import type { Store } from "../db.ts";
import { confirmed } from "../matters/decisions/evidence.ts";
import type { Fact } from "../matters/contracts.ts";
import { matterKey } from "../matters/store.ts";
import { Refused } from "../turn.ts";

export const digest = (...data: unknown[]) => createHash("sha256").update(JSON.stringify(data)).digest();

export function createKnowledgeStore(db: Store) {
  db.sqlite.run(`
    create table if not exists knowledge_keys (
      source_id integer not null, kind text not null, lookup blob not null, primary key(source_id,kind,lookup));
    create index if not exists knowledge_lookup on knowledge_keys(lookup,source_id);
    create table if not exists knowledge_sources (
      source_id integer primary key, fingerprint blob not null, conflict integer not null default 0,
      verified_release integer not null default 0);
    create index if not exists knowledge_revision on source_events(source,account_key,kind,native_id,id);
    create table if not exists memory_basis (
      memory_id integer primary key, category text not null, scope blob, inbox_id integer, recorded_at integer not null,
      replaced_by integer, removed_at integer);
    create index if not exists knowledge_memory_scope on memory_basis(scope, memory_id);
  `);
  createWithdrawalStore(db);
}

// 存等值查找键，不复制原话、邀请地址或凭据。链接内的大小写和参数都属于标识。
export function anchors(text: string, links?: Set<string>) {
  const keys = new Map<string, Buffer>();
  const put = (kind: string, input: string) => {
    if (input && input.length <= 2048 && keys.size < 24) keys.set(kind + ":" + input, digest(kind, input));
  };
  if (/^[a-z][a-z0-9_-]{1,30}:[\w:./-]{1,500}$/i.test(text)) put("reference", text);
  for (const match of text.slice(0, 32_000).matchAll(/https?:\/\/[^\s"'<>，。！？、；）】]+|\bsession:[a-f0-9]{64}\b|\b(?:[a-f0-9]{40}|[a-f0-9]{64})\b|\b(?:msg|repo):[\w:./-]+/gi)) {
    const value = match[0].replace(/[.,;!)\]]+$/, "");
    if (/^https?:/i.test(value)) {
      try {
        const url = new URL(value);
        if (!url.username && !url.password) {
          put("link", url.href);
          if (links && keys.size <= 24) links.add(digest("link", url.href).toString("hex"));
        }
      } catch { /* 不把不完整的地址降级为主机名匹配。 */ }
    } else if (/^session:/i.test(value)) put("session", value);
    else if (/^repo:/i.test(value)) put("repository", value.slice(5));
    else if (/^msg:/i.test(value)) put("reference", value);
    else put("commit", value.toLowerCase());
  }
  return [...keys.values()];
}

export const liveSource = `s.unavailable is null and s.analysis='attached' and k.conflict=0
  and (s.kind='chat' or s.kind='delivery' and s.scope_rev is not null)
  and not exists(select 1 from source_events x where x.source=s.source and x.account_key=s.account_key
    and x.kind=s.kind and x.native_id=s.native_id and (x.id>s.id or x.unavailable is not null))`;

// 删除、换版或同版内容冲突时同步撤掉派生查找键，保留原件编号和纠正记录供核查。
function invalidate(db: Store, id: number, at: number) {
  if (db.run("update knowledge_sources set conflict=1 where source_id=? and conflict=0", id)) changedVisibility(db);
  db.run("delete from knowledge_keys where source_id=?", id);
  db.run(`update memory_basis set removed_at=? where removed_at is null
    and inbox_id in (select inbox_id from source_inbox where source_id=?)`, at, id);
}

/** 调用方先存原件。重播不补来源权限，恢复前没有交付范围的老记录只留在原表。 */
export function indexMatterEvidence(db: Store, ids: number[], facts: readonly Fact[]) {
  if (facts.length !== ids.length) throw new Refused("原件和索引数量对不上");
  db.tx(() => {
    facts.forEach((f, n) => {
      if (f.kind !== "chat" && f.kind !== "delivery") return;
      const id = ids[n], row = db.get("select * from source_events where id=?", id);
      if (!row || row.source !== f.source || row.account_key !== f.accountKey || row.kind !== f.kind ||
          row.native_id !== f.nativeId || row.revision !== f.revision || row.actor_key !== f.actorKey ||
          row.chat_key !== f.chatKey || row.origin !== f.origin || row.ref !== f.ref ||
          f.kind === "delivery" && (row.scope_rev === null || row.scope_rev !== f.rev) ||
          f.kind === "chat" && (row.direction !== f.direction || row.recipient_key !== f.recipientKey)) return;
      if (f.kind === "chat") {
        const revisions = db.all(`select s.id from source_events s where s.source=? and s.account_key=? and s.kind='chat'
          and s.native_id=? and s.id<>?`, f.source, f.accountKey, f.nativeId, id);
        if (revisions.some(r => r.id > id)) return; // 旧页重放不重建旧搜索键
        for (const prior of revisions) invalidate(db, prior.id, f.receivedAt);
      }
      // 主库把原件挂到事项时只重放引用，不拿空正文替换渠道原始材料。
      if (f.kind === "chat" && !f.text && !f.unavailable) return;
      const fingerprint = f.kind === "chat" ? digest(f.text) :
        digest(f.commit, f.project, f.environment, f.attemptRef, f.servedVersion, f.state);
      const old = db.get("select * from knowledge_sources where source_id=?", id);
      if (old && !fingerprint.equals(old.fingerprint) || row.unavailable || f.unavailable) {
        invalidate(db, id, f.receivedAt);
        return;
      }
      if (old) return;
      db.run("insert into knowledge_sources(source_id,fingerprint,verified_release) values(?,?,?)", id, fingerprint, Number(confirmed(f)));
      const add = (kind: string, lookup: Buffer) => db.run("insert or ignore into knowledge_keys values(?,?,?)", id, kind, lookup);
      add("reference", digest("reference", f.ref));
      if (f.kind === "chat") {
        const links = new Set<string>();
        for (const lookup of anchors(f.text, links)) add(links.has(lookup.toString("hex")) ? "link" : "mention", lookup);
        if (f.replyTo && f.replyTo.source === f.source && f.replyTo.accountKey === f.accountKey) {
          const r = f.replyTo;
          const match = db.get(`select ref from source_events where source=? and account_key=? and kind=?
            and native_id=? and revision=? and chat_key=? and unavailable is null`,
            r.source, r.accountKey, r.kind, r.nativeId, r.revision, f.chatKey);
          if (match) add("reference", digest("reference", match.ref));
        }
      } else {
        if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(f.commit)) add("commit", digest("commit", f.commit.toLowerCase()));
        if (f.project) add("repository", digest("repository", f.project));
      }
    });
  });
}

const kinds = ["relates_to", "released_with", "may_affect", "merged"] as const;
export type Relation = { from: string; to: string; relation: typeof kinds[number]; basis: number; revoke?: boolean };

/** 合并只合并检索视图。承诺、回执、执行和许可依然属于各自的原事项。 */
export function recordRelation(db: Store, input: Relation): number {
  const { from, to, basis, relation, revoke } = input, left = matterKey(from), right = matterKey(to);
  if (!kinds.includes(relation) || left.equals(right) || !Number.isSafeInteger(basis)) throw new Refused("关联的事项或依据不对");
  return db.tx(() => {
    const source = db.get(`select s.*,k.verified_release from source_events s join knowledge_sources k on k.source_id=s.id
      join matter_events e on e.source_id=s.id where s.id=? and e.matter_id in (?,?) and e.status!='superseded' and ${liveSource}`, basis, left, right);
    if (!source || !db.get("select 1 from matters where id=?", left) || !db.get("select 1 from matters where id=?", right))
      throw new Refused("找不到两件事或有效的关联依据");
    const owner = source.origin === "owner" && source.kind === "chat" && source.direction === "outgoing";
    if ((revoke || relation === "merged") && !owner || !revoke && relation === "released_with" && !source.verified_release)
      throw new Refused("缺少主人确认或已核实的发布记录");
    const prior = db.get(`select * from matter_relations where matter_id=? and related_id=? and relation=?
      order by id desc limit 1`, left, right, relation);
    if (revoke) {
      if (prior?.revoked_event === basis) return prior.id;
      if (!prior || prior.revoked_event !== null || prior.created_event >= basis) throw new Refused("旧的依据不能拆分这条关联");
      db.run("update matter_relations set revoked_event=? where id=?", basis, prior.id);
      db.run("update matter_outbox set state='stale' where matter_id in (?,?) and state='pending'", left, right);
      return prior.id;
    }
    if (prior && prior.revoked_event === null) return prior.id;
    if (prior && prior.revoked_event >= basis) throw new Refused("这条关联已经撤销，不能重放旧依据");
    return db.insert("matter_relations", { matter_id: left, related_id: right, relation, basis_ref: "E" + basis, created_event: basis });
  });
}
