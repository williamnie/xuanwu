import type { RunnerDatabase } from "../../db/database.ts";
import { getProjectProfile } from "../../db/repositories/projectProfiles.ts";
import { personOrg } from "../circle/circlePersonOrg.ts";
import { isSystemAccountName } from "../inbox/systemAccounts.ts";
import { bt } from "../../i18n/text.ts";

const since = (now: Date) => new Date(now.getTime() - 14 * 86_400_000).toISOString();
const brief = (text: string, limit: number) => text.replace(/\s+/g, " ").trim().slice(0, limit);

export function digestProjects(db: RunnerDatabase, now: Date): string {
  const rows = db.sqlite.query<{ id: string; name: string }, [string, string]>(`
    select p.id,p.name from projects p join (
      select project_id, max(updated_at) as last_at from issues where julianday(updated_at)>=julianday(?) group by project_id
      union all
      select coalesce(nullif(d.project_id,''),nullif(e.project_id,''),c.project_id), max(coalesce(nullif(e.occurred_at,''),e.received_at))
      from external_events e left join inbox_chats c on c.id=e.inbox_chat_id
      left join inbox_decisions d on d.id=e.inbox_decision_id and d.status='active'
      where e.event_type='message' and julianday(coalesce(nullif(e.occurred_at,''),e.received_at))>=julianday(?)
      group by coalesce(nullif(d.project_id,''),nullif(e.project_id,''),c.project_id)
    ) activity on activity.project_id=p.id group by p.id order by max(activity.last_at) desc,p.id`
  ).all(since(now), since(now));
  return rows.map(project => {
    const summary = getProjectProfile(db, project.id)?.fields.summary.value;
    const delivered = db.sqlite.query<{ title: string }, [string]>(
      "select title from issues where project_id=? and status='done' order by updated_at desc,id desc limit 1"
    ).get(project.id);
    const count = db.sqlite.query<{ n: number }, [string]>(
      "select count(*) as n from issues where project_id=? and status='in_progress'"
    ).get(project.id)!.n;
    return bt("b.pi.memory.memoryDigestSources.3", { brief: brief(project.name, 40), value: brief(typeof summary === "string" ? summary : "", 70) || bt("b.pi.memory.memoryDigestSources.1"), brief2: brief(delivered?.title ?? bt("b.pi.memory.memoryDigestSources.2"), 60), count });
  }).join("\n");
}

export function digestPeople(db: RunnerDatabase, now: Date, limit = 6): string {
  const rows = db.sqlite.query<{ source: string; sender_key: string; name: string; content: string }, [string]>(`
    select e.source,e.sender_key,coalesce(nullif(p.display_name,''),nullif(e.actor,''),e.sender_key) as name,
      (select latest.content from external_events latest where latest.source=e.source
        and latest.sender_key=e.sender_key and latest.is_self=0 and latest.event_type='message'
        order by coalesce(nullif(latest.occurred_at,''),latest.received_at) desc, latest.id desc limit 1) as content
    from external_events e left join inbox_people p on p.source=e.source and p.person_key=e.sender_key
    left join inbox_chats c on c.id=e.inbox_chat_id
    where e.is_self=0 and e.sender_key<>'' and e.event_type='message'
      and coalesce(c.tier_override,'')<>'excluded' and coalesce(p.tier_override,'')<>'excluded'
      and julianday(coalesce(nullif(e.occurred_at,''),e.received_at))>=julianday(?)
      and (c.id is null or c.chat_type='direct' or e.inbox_status<>'context')
    group by e.source,e.sender_key order by count(*) desc,e.source,e.sender_key`
  ).all(since(now)).filter(row => !isSystemAccountName(row.name)).slice(0, limit);
  return rows.map(person => {
    const org = personOrg(db, person.source, person.sender_key, now);
    const topics = Date.parse(org.topics_at) >= Date.parse(since(now)) ? org.topics.map(topic => topic.text).join(bt("b.pi.memory.memoryDigestSources.4")) : "";
    return bt("b.pi.memory.memoryDigestSources.6", { brief: brief(person.name, 10), brief2: brief(org.title || org.relation_label || bt("b.pi.memory.memoryDigestSources.5"), 8), brief3: brief(topics || person.content, 18) });
  }).join("\n");
}
