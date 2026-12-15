import type { RunnerDatabase } from "../../db/database.ts";
import { PI_ACCEPTANCE_HELD_EVENT } from "./matterHeldAcceptance.ts";
import { appendMatterEvent, getMatter, matterForEntity, setMatterStatus } from "./matterStore.ts";

type Entity = "issue" | "pi_action_proposal";

export function syncMatterStatusForEntity(db: RunnerDatabase, type: Entity, id: string | number): void {
  const matterId = matterForEntity(db, type, id);
  if (matterId !== null) syncMatterStatus(db, matterId);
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
    const handled = db.sqlite.query<{ id: number; created_at: string }, [number]>(
      "select id, created_at from matter_events where matter_id = ? and kind = 'handled_elsewhere' order by id desc limit 1"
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
    const hasNewMessage = db.sqlite.query(
      "select 1 from matter_events where matter_id = ? and kind = 'new_message' and julianday(created_at) > julianday(?) limit 1"
    ).get(matterId, source.updated_at);
    if (hasNewMessage && matter.status !== "waiting_user") return;
    const status = hasNewMessage ? "open" : completed || handled ? "done" : "dropped";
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
