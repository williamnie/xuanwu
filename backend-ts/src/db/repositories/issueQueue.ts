import { isManualWork } from "../../domain/work/manualWork.ts";
import { evaluateQueueCandidate } from "../../runner/queueEligibility.ts";
import type { RunnerDatabase } from "../database.ts";
import { issueTimestamp } from "./issueCreate.ts";
import { insertIssueRunRecord, type ReservedIssueRun } from "./issueRuns.ts";
import { getIssue, type Issue } from "./issues.ts";
import { readProjectIssueDependencies } from "../../domain/work/issueDependency.ts";
import { canonicalWorkspace, isWorkspaceWaitReleased, readWorkspaceWait } from "./workspaceWaits.ts";
import { dispatchReviewPending } from "../../domain/work/dispatchReview.ts";

const STATUS_TODO = "todo";
const STATUS_IN_PROGRESS = "in_progress";
type ClaimedIssueRow = { id: number };
type CountRow = { count: number };
type ProjectCwdRow = { cwd: string };
type IssueClaimFilter = (issue: Issue) => boolean;
type ReservedIssueClaim = { issue: Issue; reservation: ReservedIssueRun };

export function claimNextIssue(
  db: RunnerDatabase,
  projectID: string,
  filter: IssueClaimFilter = () => true,
  at: Date | string = new Date()
): Issue | null {
  return reserveNextIssue(db, projectID, filter, at)?.issue ?? null;
}

export function reserveNextIssue(
  db: RunnerDatabase,
  projectID: string,
  filter: IssueClaimFilter = () => true,
  at: Date | string = new Date()
): ReservedIssueClaim | null {
  const cleanProjectID = projectID.trim();
  if (cleanProjectID === "") throw new Error("project id is required");
  const claim = db.transaction((id: string) => reserveNextIssueRecord(db, id, filter, at));
  const reservation = claim.immediate(cleanProjectID);
  if (!reservation) return null;
  const issue = getIssue(db, reservation.issue_id);
  return issue ? { issue, reservation } : null;
}

export function hasActiveExecutorWork(db: RunnerDatabase): boolean {
  return countActiveExecutorWork(db) > 0;
}

export function countActiveExecutorWork(db: RunnerDatabase): number {
  return countRows(db, `
    select count(distinct ir.id) as count
    from issue_runs ir
    where ir.ended_at=''
  `);
}

/**
 * 某个执行位置上的在途运行数：nodeID 为空表示中心本机，否则为该远程节点。
 * 各位置的并发名额相互独立，远程运行不占中心本机的名额。
 */
export function countActiveExecutorWorkAt(db: RunnerDatabase, nodeID: string): number {
  return nodeID === ""
    ? countRows(db, `
      select count(distinct ir.id) as count from issue_runs ir
      join issues i on i.id=ir.issue_id join projects p on p.id=i.project_id
      where ir.ended_at='' and p.cwd not like 'node://%'
    `)
    : countRows(db, `
      select count(distinct ir.id) as count from issue_runs ir
      join issues i on i.id=ir.issue_id join projects p on p.id=i.project_id
      where ir.ended_at='' and substr(p.cwd, 1, length(?))=?
    `, [`node://${nodeID}:`, `node://${nodeID}:`]);
}

export function hasActiveExecutorWorkForProject(
  db: RunnerDatabase,
  projectID: string,
  at: Date | string = new Date()
): boolean {
  return countActiveExecutorWorkForProject(db, projectID, at) > 0;
}

function countActiveExecutorWorkForProject(
  db: RunnerDatabase,
  projectID: string,
  at: Date | string = new Date()
): number {
  void at;
  return activeExecutorWorkHolders(db, projectID).length;
}

/** Holders of the project's execution lock: running work, or needs_user work whose workspace is not released. */
export function activeExecutorWorkHolders(db: RunnerDatabase, projectID: string): { id: number; running: boolean }[] {
  const lock = parsedProjectExecutionLockKey(db, projectID);
  const rows = db.sqlite.query<{ id: number; project_id: string; cwd: string; status: string; open_run: number }, []>(`
    select i.id,i.project_id,p.cwd,i.status,
      exists(select 1 from issue_runs ir where ir.issue_id=i.id and ir.ended_at='') as open_run
    from issues i join projects p on p.id=i.project_id
    where i.status in ('in_progress','needs_user')
      or exists(select 1 from issue_runs ir where ir.issue_id=i.id and ir.ended_at='')
  `).all();
  return rows.filter(row => (lock.kind === "cwd"
    ? row.cwd.trim() && canonicalWorkspace(row.cwd) === lock.value : row.project_id === lock.value)
    && (row.open_run || row.status === STATUS_IN_PROGRESS || !isWorkspaceWaitReleased(db, row.id)))
    .map(row => ({ id: row.id, running: Boolean(row.open_run) || row.status === STATUS_IN_PROGRESS }));
}

export function peekNextReadyIssue(
  db: RunnerDatabase,
  projectID: string,
  filter: IssueClaimFilter = () => true
): Issue | null {
  const cleanProjectID = projectID.trim();
  if (cleanProjectID === "") return null;
  const row = nextIssueRow(db, cleanProjectID, filter);
  return row ? getIssue(db, row.id) : null;
}

export function peekNextTodoIssue(db: RunnerDatabase, projectID: string): Issue | null {
  const cleanProjectID = projectID.trim();
  if (cleanProjectID === "") return null;
  const rows = db.sqlite.query<ClaimedIssueRow, [string, string]>(`
    select id from issues where project_id=? and status=?
    order by priority desc, created_at asc, id asc
  `).iterate(cleanProjectID, STATUS_TODO);
  for (const row of rows) {
    const issue = getIssue(db, row.id);
    if (issue && !isManualWork(issue)) return issue;
  }
  return null;
}

function reserveNextIssueRecord(
  db: RunnerDatabase,
  projectID: string,
  filter: IssueClaimFilter,
  at: Date | string
): ReservedIssueRun | null {
  if (hasActiveExecutorWorkForProject(db, projectID, at)) return null;
  const row = nextIssueRow(db, projectID, filter);
  if (!row) return null;
  const timestamp = issueTimestamp();
  const update = db.sqlite.run(`update issues set status=?, attempt_count=attempt_count+1,
    auto_retry_next_at='', auto_retry_reason='', error='', updated_at=?
    where id=? and status=?`, [STATUS_IN_PROGRESS, timestamp, row.id, STATUS_TODO]);
  if (update.changes !== 1) return null;
  const reservation = insertIssueRunRecord(db, row.id, { startedAt: timestamp });
  recordClaimEvent(db, row.id, timestamp);
  return reservation;
}

export function projectExecutionLockKey(db: RunnerDatabase, projectID: string): string {
  const cleanProjectID = projectID.trim();
  const cwd = db.sqlite.query<ProjectCwdRow, [string]>(
    "select cwd from projects where id=?"
  ).get(cleanProjectID)?.cwd.trim() ?? "";
  return cwd === "" ? `project:${cleanProjectID}` : `cwd:${canonicalWorkspace(cwd)}`;
}

function parsedProjectExecutionLockKey(db: RunnerDatabase, projectID: string): { kind: "cwd" | "project"; value: string } {
  const key = projectExecutionLockKey(db, projectID);
  const separator = key.indexOf(":");
  return {
    kind: key.startsWith("cwd:") ? "cwd" : "project",
    value: key.slice(separator + 1)
  };
}

function nextIssueRow(db: RunnerDatabase, projectID: string, filter: IssueClaimFilter): ClaimedIssueRow | null {
  const dependencyByIssueID = readProjectIssueDependencies(db, projectID);
  const rows = db.sqlite.query<ClaimedIssueRow, [string, string]>(`
    select id from issues where project_id=? and status=?
    order by priority desc, created_at asc, id asc
  `).all(projectID, STATUS_TODO);
  return rows.find((row) => {
    const dependency = dependencyByIssueID.get(row.id);
    if (!dependency || evaluateQueueCandidate({ dependency }).length > 0) return false;
    const issue = getIssue(db, row.id);
    if (evaluateQueueCandidate({ workspaceWaiting: readWorkspaceWait(db, row.id)?.state === "released" }).length > 0) return false;
    return issue !== null && !isManualWork(issue) && !dispatchReviewPending(db, issue) && filter(issue);
  }) ?? null;
}

function recordClaimEvent(db: RunnerDatabase, issueID: number, timestamp: string): void {
  db.sqlite.run(
    `insert into issue_events (issue_id, type, payload, created_at) values (?, ?, ?, ?)`,
    [issueID, "issue.status_changed", JSON.stringify({ status: STATUS_IN_PROGRESS }), timestamp]
  );
}

function countRows(db: RunnerDatabase, sql: string, params: string[] = []): number {
  return db.sqlite.query<CountRow, string[]>(sql).all(...params)
    .reduce((sum, row) => sum + row.count, 0);
}
