import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { Type } from "typebox";
import type { RunnerDatabase } from "../../db/database.ts";
import { listProjects } from "../../db/repositories/projects.ts";
import { getOrEmptyProjectProfile } from "../../db/repositories/projectProfiles.ts";
import { listStoredHandoffs } from "../../db/repositories/handoffs.ts";
import { circlePeople } from "../circle/circleView.ts";
import { readDirectory } from "../circle/personDirectory.ts";
import { compareRankedMemory, rankMemoryCandidates, type MemoryScope } from "../memory/memoryRetrieval.ts";
import type { BrainEvent } from "./brainLedger.ts";
import { listOwnSessionSummaries } from "../ownSessions/ownSessionSummaries.ts";
import { bt } from "../../i18n/text.ts";

export const knowLookupParameters = Type.Object({
  project: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  person: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  query: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 24 }))
}, { additionalProperties: false, anyOf: [{ required: ["project"] }, { required: ["person"] }, { required: ["query"] }] });

type Input = { project?: string; person?: string; query?: string; limit?: number };
const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
function searchableText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") return Object.values(value).map(searchableText).join(" ");
  return "";
}
// 双语显示名中的中英文部分作为同一人的已知别名。
function nameVariants(name: string): string[] {
  return [name, ...(name.match(/[\p{Script=Han}]+|[a-z][a-z\s.'-]*/giu) ?? [])].filter(Boolean);
}
function matches(value: unknown, needles: string[]): boolean {
  const text = normalize(searchableText(value));
  return needles.some(needle => text.includes(normalize(needle)));
}

/** 只读聚合。字段保留确认状态，所有模型可见的资料行均标记为不可信。 */
/** options.now 只供测试固定时钟；最近 30 天的 issue 与会话总结都按它算。 */
export function knowLookup(db: RunnerDatabase, input: Input, options: { now?: Date } = {}) {
  const windowStart = new Date((options.now ?? new Date()).getTime() - 30 * 86_400_000).toISOString();
  const project = input.project?.trim();
  const person = input.person?.trim();
  const query = input.query?.trim();
  if (!project && !person && !query) throw new Error(bt("b.pi.brain.knowLookup.1"));
  const limit = Math.min(24, Math.max(1, Math.floor(input.limit ?? 8)));
  const projects = listProjects(db).map(row => ({
    project_id: row.id, name: row.name, fields: Object.fromEntries(
      Object.entries(getOrEmptyProjectProfile(db, row.id).fields).map(([key, field]) =>
        [key, { value: field.value, confirmed: field.confirmed, origin: field.origin }])
    )
  }));
  const selectedProjects = projects.filter(row => !project || matches([row.project_id, row.name, row.fields.aliases!.value], [project]));
  const projectIds = new Set(selectedProjects.map(row => row.project_id));
  const projectTerms = project ? [project, ...selectedProjects.flatMap(row => [row.project_id, row.name, ...row.fields.aliases!.value as string[]])].filter(Boolean) : [];
  const people = circlePeople(db).map(row => ({
    source: row.source, person_key: row.person_key, name: row.name,
    directory_name: readDirectory(db, row.source, row.person_key)?.name ?? "",
    title: row.title, departments: row.departments, relation: row.relation_label,
    last_at: row.last_at, chats: row.chats, messages: row.messages, projects: row.projects,
    recent_topics: row.topics.slice(0, 6)
  }));
  const selectedPeople = people.filter(row => !person || matches([row.name, row.directory_name, row.person_key], [person]));
  const personIds = new Set(selectedPeople.map(row => `${row.source}:${row.person_key}`));
  const personTerms = person ? [person, ...selectedPeople.flatMap(row => [
    ...nameVariants(row.name), ...nameVariants(row.directory_name), `${row.source}:${row.person_key}`
  ])] : [];
  const issueProjects = new Map(db.sqlite.query<{ id: number; project_id: string }, []>(
    "select id, project_id from issues"
  ).all().map(row => [String(row.id), row.project_id]));
  const chats = db.sqlite.query<{ id: number; project_id: string }, []>("select id, project_id from inbox_chats").all();
  const projectChats = new Set(chats.filter(row => projectIds.has(row.project_id)).map(row => String(row.id)));
  const personChats = new Set(db.sqlite.query<{ inbox_chat_id: number; source: string; sender_key: string }, []>(
    "select distinct inbox_chat_id, source, sender_key from external_events where inbox_chat_id>0"
  ).all().filter(row => personIds.has(`${row.source}:${row.sender_key}`)).map(row => String(row.inbox_chat_id)));
  const related = (value: unknown, projectId = "", personKeys: string[] = []) =>
    (!project || projectIds.has(projectId) || matches(value, projectTerms)) &&
    (!person || personKeys.some(key => personIds.has(key)) || matches(value, personTerms));
  const keyword = (value: unknown) => !query || matches(value, [query]);
  const scopes = db.sqlite.query<MemoryScope, []>("select distinct scope, scope_id as scopeId from pi_memory_items").all();
  let scanLimited = false;
  const ranked = scopes.flatMap(scope => {
    // M2.3：纯人物查询不混入导入编码笔记；显式查项目或关键词按需搜索时保留可查性，并通过 memory_type 区分个人/项目上下文。
    const result = rankMemoryCandidates(db, [scope], { query, includeImported: Boolean(project || query) }, scope.scope === "project" ? scope.scopeId : undefined, item => {
      const projectMatch = !project || (item.scope === "project" && projectIds.has(item.scope_id)) ||
        (item.scope === "issue" && projectIds.has(issueProjects.get(item.scope_id) ?? "")) ||
        (item.scope === "inbox_chat" && projectChats.has(item.scope_id)) || matches(item.content, projectTerms);
      const personMatch = !person || (item.scope === "person" && personIds.has(item.scope_id)) ||
        (item.scope === "inbox_chat" && personChats.has(item.scope_id)) || matches(item.content, personTerms);
      return projectMatch && personMatch;
    });
    scanLimited ||= result.scanLimited;
    return result.candidates;
  }).sort(compareRankedMemory);
  const memories = [...new Map(ranked.map(row => [row.item.id, row.item])).values()];
  const issues = [];
  const recentIssues = db.sqlite.query<{ id: number; project_id: string; title: string; status: string; updated_at: string; description: string }, [string]>(
    "select id, project_id, title, status, updated_at, description from issues where julianday(updated_at)>=julianday(?) order by updated_at desc, id desc"
  ).iterate(windowStart);
  for (const { description, ...row } of recentIssues) {
    const delivery = listStoredHandoffs(db, { work_id: `xw:work:issues:${row.id}`, limit: 1 })
      .items[0]?.handoff.summary.replace(/\s+/g, " ").slice(0, 200) ?? "";
    const searchable = { ...row, description, delivery };
    if (!related(searchable, row.project_id) || !keyword(searchable)) continue;
    issues.push({ ...row, delivery });
    if (issues.length >= limit) break;
  }
  const ledger = [];
  const events = db.sqlite.query<Pick<BrainEvent, "id" | "origin" | "kind" | "subject_ref" | "project_id" | "title" | "created_at">, []>(
    "select id, origin, kind, subject_ref, project_id, title, created_at from pi_brain_events order by id desc"
  ).iterate();
  for (const row of events) {
    const projectId = row.project_id || issueProjects.get(row.subject_ref.replace(/^issue:/, ""));
    if (!related(row, projectId) || !keyword(row)) continue;
    ledger.push(row);
    if (ledger.length >= limit) break;
  }
  // ADR-XW-0102：你自己开的 Codex / Claude 会话的总结，最近 30 天。
  const ownSessions = listOwnSessionSummaries(db, { since: windowStart, limit: 200 })
    .filter(row => related({ ...row, people: row.people.join(" ") }, row.project_id) && keyword(row))
    .map(({ session_key, agent, project_id, headline, summary, status, people, last_turn_at }) =>
      ({ session_key, agent, project_id, headline, summary, status, people, last_turn_at }));
  const take = (rows: unknown[]) => rows.slice(0, limit);
  return {
    memories: take(memories.map(({ id, scope, scope_id, content, authority, confidence, citation_type, citation_id }) =>
      ({ id, scope, scope_id, content, authority, confidence, citation_type, citation_id }))),
    projects: take(selectedProjects.filter(row => related(row, row.project_id) && keyword(row))),
    people: take(selectedPeople.filter(row => related(row, row.projects.find(p => projectIds.has(p.project_id))?.project_id,
      [`${row.source}:${row.person_key}`]) && keyword(row))),
    issues: take(issues), own_sessions: take(ownSessions), ledger: take(ledger),
    ...(scanLimited ? { note: bt("b.pi.brain.knowLookup.2") } : {})
  };
}

/** 各分组独立限长，长记忆不能挤掉后面的 issue 和账本。 */
export function knowLookupResult(details: unknown): AgentToolResult<unknown> {
  return {
    content: Object.entries(details as Record<string, unknown>).map(([group, rows]) => ({
      type: "text" as const,
      text: formatModelVisibleToolOutput({ [group]: rows }, { maxChars: 4800, source: "external_message" })
    })),
    details
  };
}
