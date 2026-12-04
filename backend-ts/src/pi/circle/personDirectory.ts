/**
 * 圈子 · 人的组织关系（docs/design/personal-agent-experience.md 10.5）：从来源平台的通讯录查部门、职位、主管，
 * 和用户本人比，得出"汇报给你 / 你的主管 / 同部门 / 跨部门"。
 *
 * 查询经来源插件的 directory 命令（钉钉用 dws contact）。只查最近 30 天发过消息的人；查到的 7 天后再刷新，
 * 查不到的一天后再试。结果存 inbox_person_directory，本人记在 person_key='__self__'。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { fillInboxGroupName, unnamedGroupKeys } from "../../db/repositories/inbox/inboxChats.ts";
import type { DirectoryEntry, DirectoryResult } from "../../integrations/sourcePlugins/pluginDirectory.ts";
import { bt } from "../../i18n/text.ts";

export const SELF_KEY = "__self__";
const FRESH_MS = 7 * 86_400_000;
const RETRY_MS = 86_400_000;
const ACTIVE_DAYS = 30;
const BATCH = 20;

export type Relation = "reports_to_you" | "your_manager" | "same_department" | "other_department" | "";
export const RELATION_LABELS = (): Record<Exclude<Relation, "">, string> => ({
  reports_to_you: bt("b.pi.circle.personDirectory.1"), your_manager: bt("b.pi.circle.personDirectory.2"), same_department: bt("b.pi.circle.personDirectory.3"), other_department: bt("b.pi.circle.personDirectory.4")
});

export type DirectoryRecord = DirectoryEntry & { fetched_at: string; error: string };
export type DirectoryLookup = (source: string, keys: string[], groups?: string[]) => Promise<DirectoryResult>;
type GroupDirectoryOptions = { supportsGroupNames?: (source: string) => boolean; onGroupNamed?: (chatId: number) => void };

/** 跑一轮：每个支持通讯录的来源最多查 20 个人。返回查到的人数。 */
export async function refreshDirectory(db: RunnerDatabase, options: GroupDirectoryOptions & { sources: string[]; lookup: DirectoryLookup; now?: Date }): Promise<number> {
  const now = options.now ?? new Date();
  let found = 0;
  for (const source of options.sources) {
    const keys = staleKeys(db, source, now);
    const selfStale = isStale(readDirectory(db, source, SELF_KEY), now);
    // 兼容旧插件留下的群 ID 尾缀；存量群即使一直没有新消息，也会补上真名。
    const groups = options.supportsGroupNames?.(source)
      ? unnamedGroupKeys(db, source, BATCH, Math.floor(now.getTime() / DIRECTORY_REFRESH_INTERVAL_MS)) : [];
    if (keys.length === 0 && !selfStale && groups.length === 0) continue;
    const result = await options.lookup(source, keys, groups);
    const at = now.toISOString();
    if (!result.ok) {
      for (const key of keys) write(db, source, key, null, at, result.error);
      continue;
    }
    for (const [key, name] of result.groups ?? []) {
      if (!groups.includes(key) || !name) continue;
      for (const id of fillInboxGroupName(db, source, key, name)) options.onGroupNamed?.(id);
    }
    if (result.self) write(db, source, SELF_KEY, result.self, at, "");
    for (const key of keys) {
      const entry = result.people.get(key) ?? null;
      write(db, source, key, entry, at, entry ? "" : bt("b.pi.circle.personDirectory.5"));
      if (entry) found++;
    }
  }
  return found;
}

function staleKeys(db: RunnerDatabase, source: string, now: Date): string[] {
  const since = new Date(now.getTime() - ACTIVE_DAYS * 86_400_000).toISOString();
  const rows = db.sqlite.query<{ sender_key: string; fetched_at: string | null; error: string | null }, [string, string]>(`
    select e.sender_key, d.fetched_at, d.error from external_events e
    join inbox_people p on p.source=e.source and p.person_key=e.sender_key
    left join inbox_person_directory d on d.source=e.source and d.person_key=e.sender_key
    where e.source=? and e.is_self=0 and e.sender_key<>'' and e.sender_key not like 'name:%' and e.occurred_at>?
    group by e.sender_key order by max(e.occurred_at) desc limit 200`).all(source, since);
  return rows.filter((row) => isStale(row.fetched_at ? { fetched_at: row.fetched_at, error: row.error ?? "" } : null, now))
    .map((row) => row.sender_key).slice(0, BATCH);
}

function isStale(record: { fetched_at: string; error: string } | null, now: Date): boolean {
  if (!record?.fetched_at) return true;
  return now.getTime() - Date.parse(record.fetched_at) > (record.error ? RETRY_MS : FRESH_MS);
}

function write(db: RunnerDatabase, source: string, key: string, entry: DirectoryEntry | null, at: string, error: string): void {
  db.sqlite.run(`insert into inbox_person_directory (source, person_key, user_id, name, title, departments_json, manager_user_id, fetched_at, error)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(source, person_key) do update set
      user_id=case when excluded.error='' then excluded.user_id else inbox_person_directory.user_id end,
      name=case when excluded.error='' then excluded.name else inbox_person_directory.name end,
      title=case when excluded.error='' then excluded.title else inbox_person_directory.title end,
      departments_json=case when excluded.error='' then excluded.departments_json else inbox_person_directory.departments_json end,
      manager_user_id=case when excluded.error='' then excluded.manager_user_id else inbox_person_directory.manager_user_id end,
      fetched_at=excluded.fetched_at, error=excluded.error`,
  [source, key, entry?.user_id ?? "", entry?.name ?? "", entry?.title ?? "", JSON.stringify(entry?.departments ?? []), entry?.manager_user_id ?? "", at, error]);
}

export function readDirectory(db: RunnerDatabase, source: string, key: string): DirectoryRecord | null {
  const row = db.sqlite.query<Record<string, string>, [string, string]>(
    "select user_id, name, title, departments_json, manager_user_id, fetched_at, error from inbox_person_directory where source=? and person_key=?"
  ).get(source, key);
  if (!row) return null;
  let departments: DirectoryEntry["departments"] = [];
  try { departments = JSON.parse(row.departments_json || "[]"); } catch { /* 坏数据当空 */ }
  return { user_id: row.user_id ?? "", name: row.name ?? "", title: row.title ?? "", departments, manager_user_id: row.manager_user_id ?? "", fetched_at: row.fetched_at ?? "", error: row.error ?? "" };
}

/** 这个人和你的关系。 */
export function relationTo(self: DirectoryEntry | null, person: DirectoryEntry | null): Relation {
  if (!self?.user_id || !person?.user_id) return "";
  if (person.manager_user_id && person.manager_user_id === self.user_id) return "reports_to_you";
  if (self.manager_user_id && self.manager_user_id === person.user_id) return "your_manager";
  if (!self.departments.length || !person.departments.length) return "";
  const mine = new Set(self.departments.flatMap((item) => [item.id && `id:${item.id}`, item.name && `name:${item.name}`].filter(Boolean)));
  return person.departments.some((item) => mine.has(`id:${item.id}`) || mine.has(`name:${item.name}`)) ? "same_department" : "other_department";
}

export const DIRECTORY_REFRESH_INTERVAL_MS = 6 * 3_600_000;

/** 启动后 2 分钟查第一轮（等插件起来），之后每 6 小时一轮。返回停止函数。 */
export function attachDirectoryRefresh(db: RunnerDatabase, sources: () => string[], lookup: DirectoryLookup, groups: GroupDirectoryOptions = {}): () => void {
  let running = false;
  const tick = () => {
    if (running) return;
    const list = sources();
    if (list.length === 0) return;
    running = true;
    void refreshDirectory(db, { sources: list, lookup, ...groups })
      .catch((error) => console.warn("[circle] directory refresh failed:", error instanceof Error ? error.message : error))
      .finally(() => { running = false; });
  };
  const first = setTimeout(tick, 120_000);
  const timer = setInterval(tick, DIRECTORY_REFRESH_INTERVAL_MS);
  first.unref?.();
  timer.unref?.();
  return () => { clearTimeout(first); clearInterval(timer); };
}
