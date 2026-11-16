import { enqueueIssue } from "../db/repositories/issueActions.ts";
import { getIssue } from "../db/repositories/issues.ts";
import { appendRunEvent, getClaimedRun } from "../db/repositories/automationSchedulerStorage.ts";
import type { AutomationExecutor } from "./automationScheduler.ts";
import { startProjectLoop, type ProjectLoopRuntime } from "./projectLoopManager.ts";

const ENQUEUED_EVENT = "automation.issue_enqueued.v1";

export function enqueueScheduledIssue(
  { automation, database, run, now }: Parameters<AutomationExecutor>[0],
  issueID: number,
  runtime: ProjectLoopRuntime
) {
  const projectID = automation.owner.kind === "project" ? automation.owner.project_id : "";
  const result = database.transaction(() => {
    if (!getClaimedRun(database, run.run_id, run.lease_token)) throw new Error("automation lease is no longer current");
    const issue = getIssue(database, issueID);
    if (!issue || issue.project_id !== projectID) throw new Error(`scheduled Issue #${issueID} is outside its project`);
    // 入队与回执一同提交。领取者中途退出后，重试只唤醒仍在队列的 Issue。
    const delivered = database.sqlite.query("select 1 from automation_run_events where run_id=? and event_type=?")
      .get(run.run_id, ENQUEUED_EVENT);
    const detail = `Issue #${issueID} enqueued for project ${projectID}`;
    if (delivered) return { outcome: "succeeded" as const, detail, wake: issue.status === "todo" };
    if (issue.status !== "triage" && issue.status !== "todo") {
      return { outcome: "skipped" as const, detail: `Issue #${issueID} is already ${issue.status}`, wake: false };
    }
    if (issue.status === "triage") enqueueIssue(database, issueID);
    appendRunEvent(database, run, ENQUEUED_EVENT, now, detail);
    return { outcome: "succeeded" as const, detail, wake: true };
  }).immediate();
  if (result.wake) startProjectLoop(runtime, projectID);
  return { outcome: result.outcome, detail: result.detail };
}
