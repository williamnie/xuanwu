import { batchActivityEntities, entitySpec } from "./activityEntityRows.ts";
import type { RunnerDatabase } from "../../database.ts";
import { getContextBundle } from "../contextBundles.ts";
import { getExternalEvent } from "../externalEvents.ts";
import { getAttentionInboxItem, getIntakeRun } from "../intakeRuns.ts";
import { getImReplyDraft, getSyncOutbox } from "../imReplyOutbox.ts";
import { getIssue, type IssueRun } from "../issues.ts";
import { getActionProposal } from "./actionProposals.ts";
import type { PiActivityFilter, PiActivityScope } from "./activityTimelineTypes.ts";
import type { SQLValue } from "../../sql.ts";

type Clause = { sql: string; args: SQLValue[]; refs?: string[] };
type Window = Pick<PiActivityFilter, "since" | "until">;
const LIMIT = 500;
const NONE: Clause = { sql: "0", args: [] };
const ALL: Clause = { sql: "", args: [] };

/** 先在 SQL 中选出有限 ID，再复用详情映射；不反序列化整个历史表。 */
export function loadActivityEntities(db: RunnerDatabase, filter: PiActivityFilter) {
  const narrow = Boolean(filter.issueId || filter.conversationId || filter.proposalId || filter.inboxItemId);
  const recent = narrow || filter.source ? NONE : ALL;
  const sourced = narrow ? NONE : filter.source ? { sql: "source=?", args: [filter.source] } : ALL;
  return {
    bundles: read(db, "context_bundles", "created_at", getContextBundle, sourced, filter),
    inboxItems: read(db, "attention_inbox_items", "created_at", getAttentionInboxItem,
      filter.inboxItemId ? match("id", [filter.inboxItemId]) : sourced, filter.inboxItemId ? {} : filter),
    intakeRuns: read(db, "intake_runs", "updated_at", getIntakeRun, recent, filter),
    issues: read(db, "issues", "updated_at", getIssue,
      filter.issueId ? match("id", [filter.issueId]) : recent, filter.issueId ? {} : filter),
    proposals: read(db, "pi_action_proposals", "updated_at", getActionProposal,
      filter.proposalId ? match("id", [filter.proposalId]) : recent, filter.proposalId ? {} : filter),
    rawEvents: read(db, "external_events", "received_at", getExternalEvent, sourced, filter),
    replies: read(db, "im_reply_drafts", "updated_at", getImReplyDraft,
      filter.issueId ? match("issue_id", [filter.issueId]) : sourced, filter),
    syncOutbox: read(db, "sync_outbox", "updated_at", getSyncOutbox,
      filter.issueId ? match("issue_id", [filter.issueId]) : sourced, filter)
  };
}

type ActivityEntities = ReturnType<typeof loadActivityEntities>;

type ActivityIssueRun = Pick<IssueRun, "id" | "provider" | "provider_session_id" | "started_at" | "ended_at" |
  "status" | "error" | "exit_reason" | "selection_reason">;

export function listActivityIssueRuns(db: RunnerDatabase, issueID: number, window: Window): ActivityIssueRun[] {
  const conditions = ["issue_id=?"];
  const args: SQLValue[] = [issueID];
  const time = "coalesce(nullif(ended_at, ''), started_at)";
  if (validDate(window.since)) { conditions.push(`julianday(${time})>=julianday(?)`); args.push(window.since!); }
  if (validDate(window.until)) { conditions.push(`julianday(${time})<=julianday(?)`); args.push(window.until!); }
  return db.sqlite.query<ActivityIssueRun, SQLValue[]>(`
    select id, provider, provider_session_id, started_at, ended_at, status, error, exit_reason, selection_reason
    from issue_runs where ${conditions.join(" and ")}
    order by ${time} desc, id desc limit ${LIMIT}
  `).all(...args);
}

/** 精确引用不受最近窗口限制；反向关联只读取与当前范围有关的有限候选。 */
export function hydrateActivityEntities(db: RunnerDatabase, rows: ActivityEntities, scope: PiActivityScope): void {
  appendExact(db, rows.rawEvents, scope.rawEventIds, getExternalEvent);
  appendExact(db, rows.bundles, scope.bundleIds, getContextBundle);
  appendExact(db, rows.intakeRuns, scope.intakeRunIds, getIntakeRun);
  appendExact(db, rows.inboxItems, scope.inboxIds, getAttentionInboxItem);
  appendExact(db, rows.proposals, scope.proposalIds, getActionProposal);
  appendExact(db, rows.issues, scope.issueIds, getIssue);

  append(rows.bundles, read(db, "context_bundles", "created_at", getContextBundle,
    jsonMatch("event_refs_json", [...scope.rawEventIds]), {}, rows.bundles));
  append(rows.intakeRuns, read(db, "intake_runs", "updated_at", getIntakeRun, match("bundle_id", [...scope.bundleIds]), {}, rows.intakeRuns));
  append(rows.inboxItems, read(db, "attention_inbox_items", "created_at", getAttentionInboxItem,
    either(match("bundle_id", [...scope.bundleIds]), match("intake_run_id", [...scope.intakeRunIds])), {}, rows.inboxItems));
  append(rows.proposals, read(db, "pi_action_proposals", "updated_at", getActionProposal,
    jsonMatch("source_item_ids_json", [...scope.inboxIds].map(id => `attention_inbox_item:${id}`)), {}, rows.proposals));
  append(rows.issues, read(db, "issues", "updated_at", getIssue, sourceReferences(scope), {}, rows.issues));
  const replyScope = either(match("approval_action_id", [...scope.actionIds]),
    match("issue_id", [...scope.issueIds]), match("external_event_id", [...scope.rawEventIds]));
  append(rows.replies, read(db, "im_reply_drafts", "updated_at", getImReplyDraft, replyScope, scope, rows.replies));
  append(rows.syncOutbox, read(db, "sync_outbox", "updated_at", getSyncOutbox,
    match("approval_action_id", [...scope.actionIds]), scope, rows.syncOutbox));
}

function read<ID extends SQLValue, T extends { id: ID }>(
  db: RunnerDatabase, table: string, time: string, getter: (db: RunnerDatabase, id: ID) => T | null,
  clause: Clause, window: Window = {}, known: T[] = []
): T[] {
  if (clause.sql === "0") return [];
  if (clause.refs) {
    const numeric = clause.refs.filter((ref) => !ref.startsWith("proposal:"));
    const proposals = clause.refs.filter((ref) => ref.startsWith("proposal:"));
    const escape = (ref: string) => ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const patterns = [numeric.length ? `(?:${numeric.map(escape).join("|")})(?=$|[^0-9])` : "",
      proposals.length ? `(?:${proposals.map(escape).join("|")})(?=$|[^A-Za-z0-9_.:-])` : ""].filter(Boolean);
    const pattern = new RegExp(patterns.join("|"));
    const loaded = new Set(known.map((row) => row.id));
    const ids = db.sqlite.query<{ id: ID; source_turn_id: string; source_excerpt: string }, []>(
      "select id,source_turn_id,source_excerpt from issues where source_turn_id<>'' or source_excerpt<>'' order by updated_at desc,id desc"
    ).all().filter((row) => pattern.test(`${row.source_turn_id}\n${row.source_excerpt}`)).slice(0, LIMIT)
      .map((row) => row.id).filter((id) => !loaded.has(id));
    return batchActivityEntities(db, getter, ids);
  }
  const conditions = clause.sql ? [`(${clause.sql})`] : [];
  const args = [...clause.args];
  const loaded = new Set(known.map(row => row.id));
  if (validDate(window.since)) { conditions.push(`julianday(${time})>=julianday(?)`); args.push(window.since!); }
  if (validDate(window.until)) { conditions.push(`julianday(${time})<=julianday(?)`); args.push(window.until!); }
  const spec = entitySpec(getter);
  return db.sqlite.query<Record<string, unknown>, SQLValue[]>(`
    select ${spec.columns} from ${table} ${conditions.length ? `where ${conditions.join(" and ")}` : ""}
    order by ${time} desc, id desc limit ${LIMIT}
  `).all(...args).filter((row) => !loaded.has(row.id as ID)).map((row) => spec.map(row) as T);
}

function appendExact<ID extends SQLValue, T extends { id: ID }>(
  db: RunnerDatabase, rows: T[], ids: Set<ID>, getter: (db: RunnerDatabase, id: ID) => T | null
): void {
  const loaded = new Set(rows.map(row => row.id));
  rows.push(...batchActivityEntities(db, getter, [...ids].filter((id) => !loaded.has(id)).slice(0, LIMIT)));
}

function append<T extends { id: SQLValue }>(rows: T[], candidates: T[]): void {
  const loaded = new Set(rows.map(row => row.id));
  for (const row of candidates) if (!loaded.has(row.id)) { loaded.add(row.id); rows.push(row); }
}

function match(column: string, values: SQLValue[]): Clause {
  const args = [...new Set(values)].filter(value => value !== "" && value !== 0).slice(0, LIMIT);
  return args.length ? { sql: `${column} in (${args.map(() => "?").join(",")})`, args } : NONE;
}

function jsonMatch(column: string, values: SQLValue[]): Clause {
  const candidate = match("value", values);
  if (candidate.sql === "0") return NONE;
  return {
    sql: `exists (select 1 from json_each(case when json_valid(${column}) then ${column} else '[]' end) where ${candidate.sql})`,
    args: candidate.args
  };
}

function either(...clauses: Clause[]): Clause {
  const present = clauses.filter(clause => clause.sql !== "0");
  return present.length ? { sql: present.map(clause => `(${clause.sql})`).join(" or "), args: present.flatMap(clause => clause.args) } : NONE;
}

function sourceReferences(scope: PiActivityScope): Clause {
  const refs = [
    ...[...scope.rawEventIds].map(id => `external_event:${id}`),
    ...[...scope.inboxIds].map(id => `attention_inbox_item:${id}`),
    ...[...scope.proposalIds].map(id => `proposal:${id}`),
    ...[...scope.issueIds].map(id => `issue:${id}`)
  ].slice(0, LIMIT);
  if (refs.length === 0) return NONE;
  return { sql: "1", args: [], refs };
}

function validDate(value: string | undefined): boolean { return Boolean(value && Number.isFinite(Date.parse(value))); }
