import type { RunnerDatabase } from "../../db/database.ts";

type CandidateRef = { about_project: string | null; about_person: string | null };
export type CandidateScope = { scope: "person" | "project" | "global"; scopeId: string; unresolved: string };

const normalized = (value: string) => value.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, "");

/**
 * 模型给的是自由文本（人名、项目名），记忆 scope_id 必须是 `<source>:<person_key>` 或项目 id，
 * 否则按人、按项目检索都找不到。只接受唯一匹配；解析不到时归入全局，并把名字留给正文。
 */
export function resolveCandidateScope(db: RunnerDatabase, candidate: CandidateRef): CandidateScope {
  const person = candidate.about_person?.trim() ?? "";
  if (person) {
    const id = resolvePerson(db, person);
    if (id) return { scope: "person", scopeId: id, unresolved: "" };
  }
  const project = candidate.about_project?.trim() ?? "";
  if (project) {
    const id = resolveProject(db, project);
    if (id) return { scope: "project", scopeId: id, unresolved: person };
  }
  return { scope: "global", scopeId: "runner", unresolved: person || project };
}

function resolvePerson(db: RunnerDatabase, value: string): string {
  const key = normalized(value);
  const rows = db.sqlite.query<{ source: string; person_key: string; display_name: string }, []>(
    "select source, person_key, display_name from inbox_people"
  ).all();
  const exact = rows.filter(row => normalized(`${row.source}:${row.person_key}`) === key || normalized(row.person_key) === key);
  if (exact.length === 1) return `${exact[0]!.source}:${exact[0]!.person_key}`;
  const named = rows.filter(row => row.display_name && normalized(row.display_name) === key);
  return named.length === 1 ? `${named[0]!.source}:${named[0]!.person_key}` : "";
}

function resolveProject(db: RunnerDatabase, value: string): string {
  const key = normalized(value);
  const rows = db.sqlite.query<{ id: string; name: string }, []>("select id, name from projects").all();
  const matched = rows.filter(row => normalized(row.id) === key || normalized(row.name) === key);
  return matched.length === 1 ? matched[0]!.id : "";
}
