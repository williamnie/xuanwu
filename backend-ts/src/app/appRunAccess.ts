import type { RunnerDatabase } from "../db/database.ts";
import { getRun, type RunDetail } from "../db/repositories/runs.ts";
import { HttpError } from "../http/errors.ts";
import type { RunID } from "../domain/run/contracts.ts";
import { listPiApprovalRequests } from "../db/repositories/pi/approvalRequests.ts";
import type { AppCard } from "./appContract.ts";
export function rememberAppRun(db: RunnerDatabase, id: string, now = new Date()): void {
  db.sqlite.run(
    `insert into app_run_access values(?,?) on conflict(run_id) do update set last_seen_at=excluded.last_seen_at
    where last_seen_at < ?`,
    [id, now.toISOString(), new Date(now.getTime() - 60_000).toISOString()],
  );
}
export function requireAppRun(db: RunnerDatabase, id: string): RunDetail {
  const access = db.sqlite
    .query<{ last_seen_at: string }, [string]>("select last_seen_at from app_run_access where run_id=?")
    .get(id);
  if (!access || Date.parse(access.last_seen_at) < Date.now() - 24 * 3600_000)
    throw new HttpError(404, "run not available in app");
  const run = getRun(db, id as RunID);
  if (!run) throw new HttpError(404, "run not available in app");
  return run;
}
export function runIsActive(run: RunDetail): boolean {
  return ["created", "running"].includes(run.attempts.at(-1)?.status ?? "");
}
export function appRunApprovals(db: RunnerDatabase, run: RunDetail): AppCard[] {
  return listPiApprovalRequests(db, { issueId: Number(run.work_id.split(":").at(-1)) })
    .filter(
      (a) =>
        ["pending", "delivered", "resolve_failed"].includes(a.status) && [run.id, run.legacy.id].includes(a.run_id),
    )
    .map((a) => ({
      schema: "app.card.v1",
      id: `approval:${a.approval_id}`,
      kind: "decide",
      tone: "problem",
      label: "权限请求",
      subject_ref: { type: "run", id: run.id },
      headline: a.request_summary || a.summary || "允许这一步？",
      risk: "high",
      primary: { label: "仅这一次允许", decision: "approve" },
      secondary: [{ label: "拒绝", decision: "reject" }],
      run_ref: { run_id: run.id, agent: run.provider },
      updated_at: a.updated_at,
    }));
}
