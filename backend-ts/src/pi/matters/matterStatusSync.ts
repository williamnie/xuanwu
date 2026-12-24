import type { RunnerDatabase } from "../../db/database.ts";
import { PI_ACCEPTANCE_HELD_EVENT } from "./matterHeldAcceptance.ts";
import { appendMatterEvent, getMatter, matterForEntity, setMatterStatus, type Matter, type MatterStatus } from "./matterStore.ts";

type Entity = "issue" | "pi_action_proposal";

export function syncMatterStatusForEntity(db: RunnerDatabase, type: Entity, id: string | number): void {
  const matterId = matterForEntity(db, type, id);
  if (matterId !== null) syncMatterStatus(db, matterId);
}

/**
 * 主人只在聊天里回了对方一句，对方欠着的东西不因此算交了：没在等谁的返回 null（照旧结案），在等的回到等对方。
 * 对方来过消息只是叫醒这件事，不算交了；之后明确定过别的状态的，照那个状态。
 * 明确定成 in_progress 的（比如东西收到了、自己还在验收）不改成等对方，所以 matchWaitingMatter 也不会按人和话题认它，要靠分拣模型指认。
 */
function statusWhileOwed(db: RunnerDatabase, matter: Matter): MatterStatus | null {
  if (matter.status === "waiting_others") return "waiting_others";
  if (!matter.waiting_person_key) return null;
  const last = db.sqlite.query<{ kind: string; status: MatterStatus | null }, [number]>(`
    select kind, json_extract(payload_json, '$.status') as status from matter_events
    where matter_id = ? and kind in ('waited_reply', 'status_set', 'closed') order by id desc limit 1
  `).get(matter.id);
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
    select 1 from matter_events where matter_id = ?1 and kind in ('asked_user', 'status_set')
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

export function syncMatterStatus(db: RunnerDatabase, matterId: number, now = new Date()): void {
  db.sqlite.transaction(() => {
    const matter = getMatter(db, matterId);
    if (!matter || matter.merged_into || matter.status === "done" || matter.status === "dropped") return;
    const entities = db.sqlite.query<{ entity_type: Entity; entity_id: string; status: string; resolution: string; decided_by: string; updated_at: string; brain_owned: number }, [string, number]>(`
      select l.entity_type, l.entity_id, coalesce(i.status, p.status) status, coalesce(p.resolution, '') resolution, coalesce(p.decided_by, '') decided_by,
        coalesce(i.updated_at, p.updated_at) updated_at,
        exists(select 1 from issue_events e where e.issue_id = i.id and e.type = ?) brain_owned
      from matter_links l
      left join issues i on l.entity_type = 'issue' and l.entity_id = cast(i.id as text)
      left join pi_action_proposals p on l.entity_type = 'pi_action_proposal' and l.entity_id = p.id
      where l.matter_id = ? and (i.id is not null or p.id is not null)
      order by updated_at desc, l.id desc
    `).all(PI_ACCEPTANCE_HELD_EVENT, matterId);
    if (entities.some((entity) => entity.entity_type === "issue"
      ? !["done", "cancelled"].includes(entity.status)
      : entity.status === "proposed")) return;
    const handled = db.sqlite.query<{ id: number; created_at: string; reason: string | null; proposal_id: string | null }, [number]>(
      "select id, created_at, json_extract(payload_json, '$.reason') as reason, json_extract(payload_json, '$.entity_id') as proposal_id from matter_events where matter_id = ? and kind = 'handled_elsewhere' order by id desc limit 1"
    ).get(matterId);
    // 走过「验收通过、等大脑结论」的 issue 完成后，事项结不结案只看大脑（M2.8，matter_close 对照发起人原话）。
    const completed = entities.find((entity) => (entity.status === "done" && !entity.brain_owned)
      || (matter.status !== "waiting_others" && entity.resolution === "handled_by_user"));
    if (matter.status === "waiting_others" && !completed && !handled) return;
    const abandoned = entities.find((entity) => ["cancelled", "rejected"].includes(entity.status));
    const source = completed ?? (handled
      ? { entity_type: "matter_event", entity_id: String(handled.id), updated_at: handled.created_at }
      : abandoned);
    if (!source) return;
    const onlyReplied = completed ? completed.decided_by === "inbox_self_reply" : handled?.reason === "self_reply_draft";
    const reply = onlyReplied ? recordedReply(db, matterId, completed?.entity_id ?? handled?.proposal_id ?? "") : null;
    if (reply && movedOnSince(db, matterId, reply, source.updated_at)) return;
    const hasNewMessage = newerMessage(db, matterId, "new_message", reply?.replied_at ?? null, source.updated_at);
    if (hasNewMessage && matter.status !== "waiting_user") return;
    // 真的交了由大脑结案；主人在卡片上点「已处理」的照旧结案。
    const owed = onlyReplied && !hasNewMessage ? statusWhileOwed(db, matter) : null;
    if (owed === matter.status) return;
    const status = hasNewMessage ? "open" : owed ?? (completed || handled ? "done" : "dropped");
    setMatterStatus(db, matterId, status, now);
    // 主人在提案卡上点了「不用」，这件事就已经由主人定了：之前攒着、还没轮到后台回合的待决事件一并了结，
    // 免得几分钟后的后台回合看着同一句原话，又自己把主人刚否掉的事建出来（2026-12-15 #1288）。
    if (status === "dropped" && source === abandoned && abandoned.entity_type === "pi_action_proposal"
      && abandoned.resolution === "corrected" && abandoned.decided_by.startsWith("user:")) {
      db.sqlite.run(`update matter_events set decision_outcome = 'decided', decided_at = ?
        where matter_id = ? and needs_decision = 1 and decision_outcome = 'pending' and julianday(created_at) <= julianday(?)`,
      [now.toISOString(), matterId, abandoned.updated_at]);
    }
    appendMatterEvent(db, {
      matterId, kind: "status_synced", now,
      dedupeKey: `matter:status_synced:${matterId}:${status}:${source.entity_type}:${source.entity_id}`,
      payload: { status, entity_type: source.entity_type, entity_id: source.entity_id }
    });
  })();
}
