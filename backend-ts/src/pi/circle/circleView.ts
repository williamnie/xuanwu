/**
 * 圈子（docs/design/personal-agent-experience.md 5.3）：Pi 认识的项目和人，读起来像一段介绍。只读汇总：
 * - 项目：名片字段（猜的标出来）、最近的事（该项目最近的 issue）、绑定到该项目的会话数；
 * - 人：消息来源里认识的人，Pi 记住的关于他的事（person 作用域记忆）、出现在哪些项目的名片里、最近一次来消息。
 */
import { personOrg, type PersonOrg } from "./circlePersonOrg.ts";
import { isSystemAccountName } from "../inbox/systemAccounts.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { listPiMemoryItems } from "../../db/repositories/pi/memoryItems.ts";
import { getProjectProfile } from "../../db/repositories/projectProfiles.ts";
import { listProjects } from "../../db/repositories/projects.ts";
import { localRepoPath } from "../projectProfile/profileEvidence.ts";
import { emptyFields, PROFILE_FIELD_IDS, isEmptyValue, type ProfileFields, type ProfileFieldId, type ProfilePerson } from "../projectProfile/profileFields.ts";

const RECENT_ISSUES = 5;
const PEOPLE_LIMIT = 100;

export type CircleProject = {
  project_id: string;
  name: string;
  local: boolean;
  drafted_at: string;
  fields: ProfileFields;
  /** 猜的：Pi 推断、你还没确认、有内容的字段 */
  guessed: ProfileFieldId[];
  suggestions: ProfileFieldId[];
  recent: Array<{ id: number; title: string; status: string; updated_at: string }>;
  chats: number;
};

export function circleProjects(db: RunnerDatabase): CircleProject[] {
  return listProjects(db).map((project) => {
    const profile = getProjectProfile(db, project.id);
    const fields = profile?.fields ?? emptyFields();
    return {
      project_id: project.id,
      name: project.name || project.id,
      local: Boolean(localRepoPath(project)),
      drafted_at: profile?.drafted_at ?? "",
      fields,
      guessed: guessedFields(fields),
      suggestions: PROFILE_FIELD_IDS.filter((field) => fields[field].suggestion),
      recent: db.sqlite.query<{ id: number; title: string; status: string; updated_at: string }, [string]>(
        `select id, title, status, updated_at from issues where project_id=? order by updated_at desc, id desc limit ${RECENT_ISSUES}`
      ).all(project.id),
      chats: Number(db.sqlite.query<{ n: number }, [string]>("select count(*) as n from inbox_chats where project_id=?").get(project.id)?.n ?? 0)
    };
  });
}

export function guessedFields(fields: ProfileFields): ProfileFieldId[] {
  return PROFILE_FIELD_IDS.filter((field) => field !== "repo_url" && fields[field].origin === "inferred" && !fields[field].confirmed && !isEmptyValue(fields[field].value));
}

export type CirclePerson = {
  source: string;
  person_key: string;
  name: string;
  tier_override: string;
  chats: number;
  messages: number;
  last_at: string;
  memories: Array<{ id: string; content: string; confirmed: boolean }>;
  projects: Array<{ project_id: string; name: string; role: string }>;
} & PersonOrg;

type PersonRow = { source: string; person_key: string; display_name: string; tier_override: string; chats: number; messages: number; last_at: string | null };

const PERSON_SQL = `
  select p.source, p.person_key, p.display_name, p.tier_override,
    count(distinct e.inbox_chat_id) as chats, count(e.id) as messages, max(e.occurred_at) as last_at
  from inbox_people p
  left join external_events e on e.source=p.source and e.sender_key=p.person_key and e.is_self=0 and e.inbox_chat_id>0`;

export function circlePeople(db: RunnerDatabase, now = new Date()): CirclePerson[] {
  // 钉钉电话这类系统号不是人（personal-agent-experience 10.3）
  const rows = db.sqlite.query<PersonRow, []>(`${PERSON_SQL} group by p.id order by last_at desc limit ${PEOPLE_LIMIT}`).all()
    .filter((row) => !isSystemAccountName(row.display_name));
  const roster = projectRoster(db);
  return rows.map((row) => personView(db, row, roster, now));
}

export function circlePerson(db: RunnerDatabase, source: string, personKey: string): CirclePerson | null {
  const row = db.sqlite.query<PersonRow, [string, string]>(`${PERSON_SQL} where p.source=? and p.person_key=? group by p.id`).get(source, personKey);
  return row ? personView(db, row, projectRoster(db)) : null;
}

function personView(db: RunnerDatabase, row: PersonRow, roster: ReturnType<typeof projectRoster>, now = new Date()): CirclePerson {
  const name = row.display_name || row.person_key;
  return {
    ...personOrg(db, row.source, row.person_key, now),
    source: row.source, person_key: row.person_key, name, tier_override: row.tier_override,
    chats: Number(row.chats), messages: Number(row.messages), last_at: row.last_at ?? "",
    memories: listPiMemoryItems(db, { scope: "person", scopeId: `${row.source}:${row.person_key}`, disabled: 0 }).map((memory) => ({
      id: memory.id, content: memory.content, confirmed: memory.authority === "user_explicit" || Boolean(memory.authorized_by)
    })),
    projects: roster.filter((entry) => sameName(entry.person, name)).map(({ project_id, name: projectName, role }) => ({ project_id, name: projectName, role }))
  };
}

function projectRoster(db: RunnerDatabase): Array<{ project_id: string; name: string; person: string; role: string }> {
  return listProjects(db).flatMap((project) => {
    const people = getProjectProfile(db, project.id)?.fields.people.value;
    if (!Array.isArray(people)) return [];
    return (people as ProfilePerson[]).flatMap((entry) => entry && typeof entry === "object" && entry.name
      ? [{ project_id: project.id, name: project.name || project.id, person: String(entry.name), role: String(entry.role ?? "") }]
      : []);
  });
}

/** 名片里写"孟浩"，钉钉显示名可能是"孟浩 Meng Hao"：相同、按空格拆开后某段相同，或两字以上互相包含，算同一个人。 */
function sameName(a: string, b: string): boolean {
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  if (!x || !y) return false;
  if (x === y || y.split(/\s+/).includes(x) || x.split(/\s+/).includes(y)) return true;
  return (x.length >= 2 && y.includes(x)) || (y.length >= 2 && x.includes(y));
}
