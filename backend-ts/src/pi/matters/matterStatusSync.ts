import type { RunnerDatabase } from "../../db/database.ts";
import { openActions, unreturnedActions } from "../actions/actionReturns.ts";
import { PI_ACCEPTANCE_HELD_EVENT } from "./matterHeldAcceptance.ts";
import { pendingAnsweredByOwner } from "./matterOwnerAnswers.ts";
import { matterConversationId, matterSession } from "./matterSessionStore.ts";
import { appendMatterEvent, DRAFT_CLOSED_EVENT, getMatter, matterForEntity, MERGED_HISTORY_EVENT, mergedFamily, setMatterStatus, type Matter, type MatterStatus } from "./matterStore.ts";

type Entity = "issue" | "pi_action_proposal";

export function syncMatterStatusForEntity(db: RunnerDatabase, type: Entity, id: string | number): void {
  const matterId = matterForEntity(db, type, id);
  if (matterId !== null) syncMatterStatus(db, matterId);
}

/**
 * 合并之前的下落（见 mergeMatters）：并进来的那件的，不替这件事做决定；它当时还在办的，这件自己之前的下落也不算数，免得把它的活一起结掉。
 * 编号的 JSON 列表，查询里直接排除。
 * 合并之后又重新开过的任务不在里面，它这次的结果照常算。
 */
function mergedPast(db: RunnerDatabase, matterId: number): string {
  return JSON.stringify(db.sqlite.query<{ ref: string }, [number, string]>(`
    with merges as (select payload_json as p from matter_events where matter_id = ?1 and kind = ?2),
      lists as (select p, json_extract(p, '$.past') as refs from merges
        union all select p, json_extract(p, '$.kept') from merges where json_extract(p, '$.from_live'))
    select r.value as ref from lists, json_each(lists.refs) r
      where not exists (select 1 from issue_events v where r.value = 'issue:' || v.issue_id and v.id > json_extract(lists.p, '$.issue_event_id')
        and v.type = 'issue.status_changed' and json_extract(v.payload, '$.status') not in ('done', 'cancelled'))
  `).all(matterId, MERGED_HISTORY_EVENT).map((row) => row.ref));
}

/**
 * 主人只在聊天里回了对方一句，对方欠着的东西不因此算交了：没在等谁的返回 null（照旧结案），在等的回到等对方。
 * 对方来过消息只是叫醒这件事，不算交了；之后明确定过别的状态的，照那个状态。
 * 明确定成 in_progress 的（比如东西收到了、自己还在验收）不改成等对方，所以 matchWaitingMatter 也不会按人和话题认它，要靠分拣模型指认。
 */
function statusWhileOwed(db: RunnerDatabase, matter: Matter, past: string): MatterStatus | null {
  if (matter.status === "waiting_others") return "waiting_others";
  if (!matter.waiting_person_key) return null;
  const last = db.sqlite.query<{ kind: string; status: MatterStatus | null }, [number, string]>(`
    select kind, json_extract(payload_json, '$.status') as status from matter_events
    where matter_id = ? and kind in ('waited_reply', 'status_set', 'closed')
      and 'matter_event:' || id not in (select value from json_each(?)) order by id desc limit 1
  `).get(matter.id, past);
  if (!last || last.kind === "waited_reply") return "waiting_others";
  return last.kind === "closed" || last.status === "dropped" ? null : last.status;
}

type RecordedReply = { first_id: number | null; replied_at: string | null };

/** 作废这份草稿的那句回复：真正说出来的时间，以及它第一次记到这件事上的位置（旧回合晚到的重复草稿会把同一句再记一次）。 */
function recordedReply(db: RunnerDatabase, matterId: number, proposalId: string): RecordedReply {
  return db.sqlite.query<RecordedReply, [number, string]>(`
    with own as (select min(id) as id, max(json_extract(payload_json, '$.replied_at')) as at from matter_events
      where matter_id = ?1 and kind in ('handled_elsewhere', 'status_synced') and json_extract(payload_json, '$.entity_id') = ?2)
    select own.at as replied_at, coalesce((select min(e.id) from matter_events e
      where e.matter_id = ?1 and e.kind = 'handled_elsewhere' and json_extract(e.payload_json, '$.replied_at') = own.at), own.id) as first_id from own
  `).get(matterId, proposalId)!;
}

/** 主人回了对方之后，又问了主人、又定过状态、等的人又来了消息：以后来的为准，重跑同步不能拿那次回复再改一遍。 */
function movedOnSince(db: RunnerDatabase, matterId: number, reply: RecordedReply, decidedAt: string): boolean {
  return newerMessage(db, matterId, "waited_reply", reply.replied_at, decidedAt) || Boolean(db.sqlite.query<unknown, [number, number | null, string]>(`
    select 1 from matter_events where matter_id = ?1 and kind in ('asked_user', 'status_set', 'owner_status')
      and case when ?2 is not null then id > ?2 else julianday(created_at) > julianday(?3) end limit 1
  `).get(matterId, reply.first_id, decidedAt));
}

/** 知道主人那句话是什么时候说的，就和对方消息真正的发出时间比；不知道的，比记录时间。 */
function newerMessage(db: RunnerDatabase, matterId: number, kind: "new_message" | "waited_reply", repliedAt: string | null, decidedAt: string): boolean {
  return Boolean(db.sqlite.query<unknown, [number, string, string | null, string]>(`
    select 1 from matter_events e left join external_events x on x.id = json_extract(e.payload_json, '$.event_id')
    where e.matter_id = ?1 and e.kind = ?2 and case when ?3 is not null and x.id is not null
      then julianday(x.occurred_at) > julianday(?3) else julianday(e.created_at) > julianday(?4) end limit 1
  `).get(matterId, kind, repliedAt, decidedAt));
}

type Closing = { event_id: number | null; at: string };
/** 草稿关掉之后又有了话的：等的人来了消息、又问了主人、又定过状态、主人重新打开或补了要求。以后来的为准。 */
const LATER_WORD_KINDS = ["waited_reply", "asked_user", "status_set", "owner_status", "owner_amended"];

/** 按事件编号比先后；以前关掉的、关掉时还没挂上来的草稿没有编号，比记录时间。 */
function happenedAfter(db: RunnerDatabase, matterId: number, kinds: string[], closing: Closing): boolean {
  return Boolean(db.sqlite.query<unknown, [number, string, number | null, string]>(`
    select 1 from matter_events where matter_id = ?1 and kind in (select value from json_each(?2))
      and case when ?3 is not null then id > ?3 else julianday(created_at) > julianday(?4) end limit 1
  `).get(matterId, JSON.stringify(kinds), closing.event_id, closing.at));
}

/** 问了主人、还没有下文：草稿没了不等于问题有了答案。 */
function askedOwner(db: RunnerDatabase, matter: Matter, past: string): boolean {
  return matter.status === "waiting_user" && db.sqlite.query<{ kind: string }, [number, string]>(`
    select kind from matter_events where matter_id = ? and kind in ('asked_user', 'waited_reply', 'status_set', 'status_synced', 'owner_status', 'dispatch_proposed')
      and 'matter_event:' || id not in (select value from json_each(?)) order by id desc limit 1
  `).get(matter.id, past)?.kind === "asked_user";
}

/**
 * 草稿关掉了，这件事还有没有别的要办：会话的回合还没停（看过的待决事件没了结），它提交的动作还在等主人批准或结果还没送回来，
 * 或者有会话还没看到的——送回来的结果、主人补的要求、这份草稿没回到的别的消息。
 * 并进来的事，动作还记在原来那段会话上，也要算；它们看到哪条了取最靠后的，宁可多等一个回合。
 */
function workLeft(db: RunnerDatabase, matterId: number, draftId: string): boolean {
  const family = mergedFamily(db, matterId);
  return family.map(matterConversationId).some((conversationId) => openActions(db, conversationId).length > 0 || unreturnedActions(db, { conversationId }).length > 0) || Boolean(db.sqlite.query<unknown, [number, number, string]>(`
    select 1 from matter_events where matter_id = ?1 and needs_decision = 1 and decision_outcome = 'pending' and (id <= ?2 or kind in ('action_result', 'owner_amended')
      or 'external_event:' || json_extract(payload_json, '$.event_id') not in (select e.value from pi_action_proposals p, json_each(p.evidence_refs_json) e where p.id = ?3)) limit 1
  `).get(matterId, Math.max(...family.map((id) => matterSession(db, id).seen_event_id)), draftId));
}

/** 还有没办的：等主人点的授权，或者主人那句回复没答到的待决事件（别人的问题、没交代的结果、他刚补的要求）。会话办完再对齐，不能一起结掉。 */
function unfinishedWork(db: RunnerDatabase, matterId: number): boolean {
  return mergedFamily(db, matterId).some((id) => openActions(db, matterConversationId(id)).length > 0) || !pendingAnsweredByOwner(db, matterId);
}

/**
 * 主人对一条回复草稿点了「不用」：它依据的那几条消息就了结了，后台回合不再拿来起草一遍。只看这份草稿，
 * 事项现在能不能改状态、有没有别的卡开着都一样；别的消息（比如对方已经交了）照常交给后台回合。
 */
function settleDeclinedDrafts(db: RunnerDatabase, matterId: number, now: Date): void {
  db.sqlite.run(`update matter_events set decision_outcome = 'decided', decided_at = ?1
    where matter_id = ?2 and needs_decision = 1 and decision_outcome = 'pending' and 'external_event:' || json_extract(payload_json, '$.event_id') in (
      select e.value from matter_links l join pi_action_proposals p on p.id = l.entity_id, json_each(p.evidence_refs_json) e
      where l.matter_id = ?2 and l.entity_type = 'pi_action_proposal' and l.role = 'draft'
        and p.status = 'rejected' and p.resolution = 'corrected' and p.decided_by like 'user:%')`, [now.toISOString(), matterId]);
}

export function syncMatterStatus(db: RunnerDatabase, matterId: number, now = new Date()): void {
  db.sqlite.transaction(() => {
    const matter = getMatter(db, matterId);
    if (!matter || matter.merged_into) return;
    settleDeclinedDrafts(db, matterId, now);
    if (matter.status === "done" || matter.status === "dropped") return;
    const past = mergedPast(db, matterId);
    const linked = db.sqlite.query<{ entity_type: Entity; entity_id: string; role: string; status: string; resolution: string; decided_by: string; updated_at: string; brain_owned: number; closed_id: number | null; past: number }, [string, string, string, number]>(`
      select l.entity_type, l.entity_id, l.role, coalesce(i.status, p.status) status, coalesce(p.resolution, '') resolution, coalesce(p.decided_by, '') decided_by,
        coalesce(i.updated_at, p.updated_at) updated_at,
        exists(select 1 from issue_events e where e.issue_id = i.id and e.type = ?) brain_owned,
        (select c.id from matter_events c where c.dedupe_key = ? || ':' || p.id) closed_id,
        l.entity_type || ':' || l.entity_id in (select value from json_each(?)) past
      from matter_links l
      left join issues i on l.entity_type = 'issue' and l.entity_id = cast(i.id as text)
      left join pi_action_proposals p on l.entity_type = 'pi_action_proposal' and l.entity_id = p.id
      where l.matter_id = ? and (i.id is not null or p.id is not null)
      order by updated_at desc, l.id desc
    `).all(PI_ACCEPTANCE_HELD_EVENT, DRAFT_CLOSED_EVENT, past, matterId);
    if (linked.some((entity) => entity.entity_type === "issue"
      ? !["done", "cancelled"].includes(entity.status)
      : entity.status === "proposed")) return;
    const entities = linked.filter((entity) => !entity.past);
    const handled = db.sqlite.query<{ id: number; created_at: string; reason: string | null; proposal_id: string | null }, [number, string]>(
      "select id, created_at, json_extract(payload_json, '$.reason') as reason, json_extract(payload_json, '$.entity_id') as proposal_id from matter_events where matter_id = ? and kind = 'handled_elsewhere' and 'matter_event:' || id not in (select value from json_each(?)) order by id desc limit 1"
    ).get(matterId, past);
    // 走过「验收通过、等大脑结论」的 issue 完成后，事项结不结案只看大脑（M2.8，matter_close 对照发起人原话）。
    const completed = entities.find((entity) => (entity.status === "done" && !entity.brain_owned)
      || (matter.status !== "waiting_others" && entity.resolution === "handled_by_user"));
    if (matter.status === "waiting_others" && !completed && !handled) return;
    const ended = entities.filter((entity) => ["cancelled", "rejected"].includes(entity.status) && entity.resolution !== "handled_by_user");
    // 先后关掉几份草稿的，看最后关掉的那份：按关掉时记的编号找，时间可能一样。
    const abandoned = ended[0]?.role === "draft" && ended[0].closed_id !== null
      ? ended.reduce((last, entity) => entity.role === "draft" && (entity.closed_id ?? 0) > last.closed_id! ? entity : last) : ended[0];
    // 没发出去就关掉的回复草稿（会话撤回、主人不要、规则拦下、被任务卡顶替）：只是这句话不说了，不等于这件事不办了。
    const unsent = abandoned?.role === "draft" ? abandoned : undefined;
    const closing: Closing | null = unsent ? { event_id: unsent.closed_id, at: unsent.updated_at } : null;
    let source = completed ?? (handled
      ? { entity_type: "matter_event", entity_id: String(handled.id), updated_at: handled.created_at }
      : abandoned);
    if (!source) return;
    const onlyReplied = completed ? completed.decided_by === "inbox_self_reply" : handled?.reason === "self_reply_draft";
    const reply = onlyReplied ? recordedReply(db, matterId, completed?.entity_id ?? handled?.proposal_id ?? "") : null;
    // 主人回过之后对方又问、又起草的那条也没发：看后来这条，不看那次回复。
    const askedAgain = reply !== null && movedOnSince(db, matterId, reply, source.updated_at);
    if (askedAgain) {
      if (!unsent || !(closing!.event_id && reply!.first_id ? closing!.event_id > reply!.first_id : unsent.updated_at > source.updated_at)) return;
      source = unsent;
    }
    const closed = source === unsent ? closing : null;
    if (closed && (askedOwner(db, matter, past) || happenedAfter(db, matterId, LATER_WORD_KINDS, closed))) return;
    const hasNewMessage = closed ? happenedAfter(db, matterId, ["new_message"], closed)
      : newerMessage(db, matterId, "new_message", reply?.replied_at ?? null, source.updated_at);
    if (hasNewMessage && matter.status !== "waiting_user") return;
    // 真的交了由大脑结案；主人在卡片上点「已处理」的照旧结案。
    const owed = (onlyReplied || closed) && !hasNewMessage ? statusWhileOwed(db, matter, past) : null;
    if (askedAgain && owed === null) return;
    const status = hasNewMessage ? "open" : owed ?? (completed || handled ? "done" : "dropped");
    if (owed === matter.status) return;
    // 会话撤回草稿多半是要重写或先去查，等它办完再看；这时就作废，批准结果回来也叫不醒它了。
    if (closed && status === "dropped" && workLeft(db, matterId, unsent!.entity_id)) return;
    // 主人在提案卡上点了「不用」，这件事就已经由主人定了：之前攒着、还没轮到后台回合的待决事件一并了结，
    // 免得几分钟后的后台回合看着同一句原话，又自己把主人刚否掉的事建出来（2026-12-15 #1288）。
    const declined = status === "dropped" && source === abandoned && abandoned.entity_type === "pi_action_proposal"
      && abandoned.resolution === "corrected" && abandoned.decided_by.startsWith("user:");
    if ((status === "done" || status === "dropped") && !declined && unfinishedWork(db, matterId)) return;
    setMatterStatus(db, matterId, status, now, { turn: declined ? undefined : "keep" });
    appendMatterEvent(db, {
      matterId, kind: "status_synced", now,
      dedupeKey: `matter:status_synced:${matterId}:${status}:${source.entity_type}:${source.entity_id}`,
      payload: { status, entity_type: source.entity_type, entity_id: source.entity_id }
    });
  })();
}
