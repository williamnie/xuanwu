import type { RunnerDatabase } from "../../database.ts";
import { cleanString } from "../../../util/values.ts";
import { inboxTierOverride, type InboxTierOverride } from "./inboxTypes.ts";

export type InboxPersonRecord = {
  id: number;
  source: string;
  person_key: string;
  display_name: string;
  tier_override: InboxTierOverride;
  updated_at: string;
};

const COLUMNS = "id, source, person_key, display_name, tier_override, updated_at";

/** 记录对方；显示名以最新非空值为准。本人身份不存这里（TD-1 4.2）。 */
export function upsertInboxPerson(
  db: RunnerDatabase, input: { source: string; person_key: string; display_name?: string }, timestamp = new Date()
): InboxPersonRecord {
  const source = cleanString(input.source);
  const key = cleanString(input.person_key);
  if (source === "" || key === "") throw new Error("inbox person requires source and person_key");
  db.sqlite.run(
    `insert into inbox_people (source, person_key, display_name, updated_at) values (?, ?, ?, ?)
     on conflict(source, person_key) do update set
       display_name=case when excluded.display_name<>'' then excluded.display_name else inbox_people.display_name end,
       updated_at=excluded.updated_at`,
    [source, key, cleanString(input.display_name), timestamp.toISOString()]
  );
  const saved = findInboxPerson(db, source, key);
  if (!saved) throw new Error("inbox person missing after write");
  return saved;
}

export function findInboxPerson(db: RunnerDatabase, source: string, personKey: string): InboxPersonRecord | null {
  const row = db.sqlite.query<Record<string, unknown>, [string, string]>(
    `select ${COLUMNS} from inbox_people where source=? and person_key=?`
  ).get(cleanString(source), cleanString(personKey));
  return row ? mapInboxPerson(row) : null;
}

/** 人的显式档位；不存在时先建档。 */
export function setInboxPersonTier(
  db: RunnerDatabase, source: string, personKey: string, tier: InboxTierOverride, timestamp = new Date()
): InboxPersonRecord {
  const clean = inboxTierOverride(tier);
  upsertInboxPerson(db, { source, person_key: personKey }, timestamp);
  db.sqlite.run("update inbox_people set tier_override=?, updated_at=? where source=? and person_key=?",
    [clean, timestamp.toISOString(), cleanString(source), cleanString(personKey)]);
  return findInboxPerson(db, source, personKey)!;
}

export function getInboxPerson(db: RunnerDatabase, id: number): InboxPersonRecord | null {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const row = db.sqlite.query<Record<string, unknown>, [number]>(`select ${COLUMNS} from inbox_people where id=?`).get(id);
  return row ? mapInboxPerson(row) : null;
}

/** 一组发送方在某来源下的档案（会话详情里列参与者用）。 */
export function listInboxPeopleByKeys(db: RunnerDatabase, source: string, personKeys: string[]): InboxPersonRecord[] {
  const keys = [...new Set(personKeys.map(cleanString).filter(Boolean))];
  if (keys.length === 0) return [];
  return db.sqlite.query<Record<string, unknown>, string[]>(
    `select ${COLUMNS} from inbox_people where source=? and person_key in (${keys.map(() => "?").join(", ")}) order by id`
  ).all(cleanString(source), ...keys).map(mapInboxPerson);
}

/** 某来源下的人（插件详情"会话"Tab 改人的档位用），显式档位在前，再按最近更新。 */
export function listInboxPeople(db: RunnerDatabase, source: string, limit = 200): InboxPersonRecord[] {
  const capped = Math.max(1, Math.min(Math.trunc(limit) || 200, 500));
  return db.sqlite.query<Record<string, unknown>, [string, number]>(
    `select ${COLUMNS} from inbox_people where source=? order by (tier_override<>'') desc, updated_at desc, id desc limit ?`
  ).all(cleanString(source), capped).map(mapInboxPerson);
}

function mapInboxPerson(row: Record<string, unknown>): InboxPersonRecord {
  let tier: InboxTierOverride = "";
  try { tier = inboxTierOverride(row.tier_override); } catch { tier = ""; }
  return {
    id: Number(row.id),
    source: String(row.source ?? ""),
    person_key: String(row.person_key ?? ""),
    display_name: String(row.display_name ?? ""),
    tier_override: tier,
    updated_at: String(row.updated_at ?? "")
  };
}
