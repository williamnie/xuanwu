import { redactedUserVisibleText } from "../util/redact.ts";

export function logProjectLoopError(error: unknown, projectId: string): void {
  console.error(JSON.stringify({
    event: "runner.project_loop_error", timestamp: new Date().toISOString(),
    ok: false, service: "xuanwu backend-ts", projectId,
    error: redactedUserVisibleText(error instanceof Error ? error.message : String(error)).slice(0, 500)
  }));
}

/** 写到进程日志，数据库不可写时也能用 Issue/Run 找回首个异常。 */
export function logIssueRunError(
  issueID: number, runID: string, stage: string, error: unknown
): void {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  console.error(JSON.stringify({
    event: "runner.issue_run_error", timestamp: new Date().toISOString(),
    issue_id: issueID, issue_run_id: runID, stage,
    error: redactedUserVisibleText(error instanceof Error ? error.message : String(error)).slice(0, 500),
    ...(typeof code === "string" || typeof code === "number" ? { error_code: code } : {})
  }));
}
