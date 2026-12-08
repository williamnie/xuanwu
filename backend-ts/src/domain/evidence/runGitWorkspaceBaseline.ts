import { createHash } from "node:crypto";
import type { RunnerDatabase } from "../../db/database.ts";
import { recordIssueEvent } from "../../db/repositories/issueEvents.ts";
import {
  ISSUE_RUN_GIT_WORKSPACE_BASELINE_CONTRACT,
  requiredText,
  normalizedPath,
  workspaceStatus,
  compareWorkspaceEntry,
  canonicalTimestamp,
  gitObjectID
} from "./runGitWorkspaceBaselineObservation.ts";

export const ISSUE_RUN_GIT_WORKSPACE_BASELINE_EVENT = "issue.run_git_workspace_baseline.v1";

export type WorkspaceEntry = {
  content_oid: string;
  path: string;
  status: string;
};

export type CapturedGitWorkspaceBaseline = {
  base_revision: string;
  captured_at: string;
  entries: WorkspaceEntry[];
  snapshot_sha256: string;
};

export type WorkspaceBaseline = CapturedGitWorkspaceBaseline & {
  contract: typeof ISSUE_RUN_GIT_WORKSPACE_BASELINE_CONTRACT;
  run_id: string;
};

export function recordCapturedIssueRunGitWorkspaceBaseline(
  db: RunnerDatabase,
  issueID: number,
  runID: string,
  input: CapturedGitWorkspaceBaseline
): WorkspaceBaseline {
  const entries = input.entries.map((entry) => ({
    content_oid: requiredText(entry.content_oid, "workspace content oid"),
    path: normalizedPath(entry.path),
    status: workspaceStatus(entry.status)
  })).sort(compareWorkspaceEntry);
  const snapshotSha256 = createHash("sha256").update(`${JSON.stringify(entries)}\n`).digest("hex");
  if (snapshotSha256 !== input.snapshot_sha256) throw new Error("workspace snapshot fingerprint is invalid");
  const baseline = {
    base_revision: input.base_revision.trim().toLowerCase(),
    captured_at: canonicalTimestamp(input.captured_at),
    contract: ISSUE_RUN_GIT_WORKSPACE_BASELINE_CONTRACT,
    entries,
    run_id: requiredText(runID, "Run id"),
    snapshot_sha256: snapshotSha256
  };
  if (!gitObjectID(baseline.base_revision)) throw new Error("Run Git base revision must be a full object id");
  recordIssueEvent(db, issueID, ISSUE_RUN_GIT_WORKSPACE_BASELINE_EVENT, baseline);
  return baseline;
}

export function readIssueRunGitWorkspaceBaseline(db: RunnerDatabase, issueID: number, runID: string): WorkspaceBaseline | null {
  const rows = db.sqlite.query<{ payload: string }, [number, string, string]>(`
    select payload from issue_events
    where issue_id=? and type=? and json_valid(payload) and json_extract(payload, '$.run_id')=?
    order by id desc limit 20
  `).all(issueID, ISSUE_RUN_GIT_WORKSPACE_BASELINE_EVENT, runID);
  for (const row of rows) {
    try {
      const value = JSON.parse(row.payload) as Partial<WorkspaceBaseline>;
      if (value.contract !== ISSUE_RUN_GIT_WORKSPACE_BASELINE_CONTRACT || value.run_id !== runID ||
        !Array.isArray(value.entries) || typeof value.base_revision !== "string") continue;
      const entries = value.entries.map((entry) => ({
        content_oid: requiredText(entry.content_oid, "workspace content oid"),
        path: normalizedPath(entry.path),
        status: workspaceStatus(entry.status)
      })).sort(compareWorkspaceEntry);
      const snapshotSha256 = requiredText(value.snapshot_sha256, "workspace snapshot sha256");
      const expectedSnapshot = createHash("sha256")
        .update(`${JSON.stringify(entries)}\n`)
        .digest("hex");
      if (snapshotSha256 !== expectedSnapshot) continue;
      const baseRevision = value.base_revision.trim().toLowerCase();
      if (!gitObjectID(baseRevision)) continue;
      return {
        base_revision: baseRevision,
        captured_at: canonicalTimestamp(value.captured_at),
        contract: ISSUE_RUN_GIT_WORKSPACE_BASELINE_CONTRACT,
        entries,
        run_id: runID,
        snapshot_sha256: snapshotSha256
      };
    } catch {
      continue;
    }
  }
  return null;
}

export { ISSUE_RUN_GIT_WORKSPACE_BASELINE_CONTRACT } from "./runGitWorkspaceBaselineObservation.ts";
