import type { RunnerDatabase } from "../../db/database.ts";
import {
  finalizeIssueRunPreparation,
  type ReservedIssueRun,
  type RunPreparationResult
} from "../../db/repositories/issueRuns.ts";
import { observeGitWorkspaceBaseline } from "./gitWorkspaceObservation.ts";
import { captureExecutionEvidenceContext, recordExecutionEvidenceContext } from "../acceptance/executionEvidenceContext.ts";
import { validateReacquiredWorkspace } from "../review/workspaceWait.ts";
import { isSqliteContention } from "../../http/errors.ts";
import { logIssueRunError } from "../../observability/issueRunDiagnostics.ts";

export async function prepareReservedIssueRun(
  db: RunnerDatabase,
  reservation: ReservedIssueRun,
  observe: typeof observeGitWorkspaceBaseline = observeGitWorkspaceBaseline
): Promise<RunPreparationResult> {
  const context = captureExecutionEvidenceContext(db, reservation.issue_id);
  const baseline = reservation.project_cwd
    ? await observe({ project_cwd: reservation.project_cwd, run_id: reservation.run_id })
    : null;
  if (!await validateReacquiredWorkspace(db, reservation.issue_id, reservation.run_id)) {
    return { status: "claim_invalidated", run: null };
  }
  // 基线和启动上下文一起提交。遇锁只重试这笔事务，每次都重新核对 Run 的归属。
  const commit = db.transaction(() => {
    const result = finalizeIssueRunPreparation(db, reservation, baseline);
    if (result.status === "ready") recordExecutionEvidenceContext(db, reservation.issue_id, reservation.run_id, "start", context);
    return result;
  });
  const delays = [100, 250, 500, 1_000, 2_000];
  for (let attempt = 0; ; attempt++) {
    try { return commit.immediate(); }
    catch (error) {
      const delay = delays[attempt];
      if (delay === undefined || !isSqliteContention(error)) throw error;
      if (attempt === 0) logIssueRunError(reservation.issue_id, reservation.run_id, "run_preparation_busy", error);
      await Bun.sleep(delay);
    }
  }
}
