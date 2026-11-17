import { describe, expect, test } from "bun:test";
import { claimDueAutomationRuns } from "../db/repositories/automationScheduler.ts";
import { getAutomation, getAutomationTrigger, listAutomationRuns } from "../db/repositories/automations.ts";
import { createIssue } from "../db/repositories/issueCreate.ts";
import { updateIssue } from "../db/repositories/issueUpdate.ts";
import { getIssue, listIssueRuns } from "../db/repositories/issues.ts";
import { createIssueEnqueueCron } from "../pi/runnerTools/runnerIssueScheduleActions.ts";
import { ISSUE_ENQUEUE_WORKFLOW_REF } from "../domain/automation/scheduleKinds.ts";
import { createNativeAutomationExecutor } from "./automationRuntime.ts";
import { runDueAutomations } from "./automationScheduler.ts";
import { fixture, FixtureProvider, NOW, waitUntil } from "./automationRuntimeTestFixtures.ts";
import { isProjectLoopActive } from "./projectLoopManager.ts";

async function scheduled(status = "triage", nextRunAt = NOW.toISOString()) {
  const database = await fixture();
  database.sqlite.run("update projects set auto_run=1 where id='demo'");
  const provider = new FixtureProvider();
  const issue = createIssue(database, { project_id: "demo", status: status === "todo" ? "todo" : "triage", title: "Review the scheduled change" });
  const { automation_id } = createIssueEnqueueCron(database, { issue_id: issue.id, next_run_at: nextRunAt });
  // 定时之后、到点之前 Issue 状态可能已经变化（被手动启动、完成、取消……）。
  if (status !== "triage" && status !== "todo") database.sqlite.run("update issues set status=? where id=?", [status, issue.id]);
  const executeAutomation = createNativeAutomationExecutor({ database, providers: { [provider.id]: provider } });
  const scan = (now = NOW) => runDueAutomations({ database, now, executeAutomation });
  return { database, issue, automation_id, provider, executeAutomation, scan };
}

describe("PI scheduled Issue enqueue", () => {
  test("a saved one-shot dispatches its existing triage Issue exactly once through the project loop", async () => {
    const { database, issue, automation_id, provider, scan } = await scheduled();
    expect(getAutomation(database, automation_id)?.idempotency_namespace).toBe(`issue.schedule_enqueue:${issue.id}:${automation_id}`);
    await scan(new Date(NOW.getTime() - 1000));
    expect(getIssue(database, issue.id)?.status).toBe("triage");
    expect(provider.inputs).toHaveLength(0);

    const scans = await Promise.all([scan(), scan()]);
    expect(scans.map(row => row.executed).sort()).toEqual([0, 1]);
    await waitUntil(() => !isProjectLoopActive("demo", database));
    expect(provider.inputs).toHaveLength(1);
    expect(provider.inputs[0]?.issueId).toBe(issue.id);
    expect(provider.inputs[0]?.prompt).toContain(issue.title);
    expect(listIssueRuns(database, issue.id)).toHaveLength(1);
    expect(getAutomation(database, automation_id)?.next_run_at).toBeNull();
    expect(getAutomation(database, automation_id)?.status).toBe("archived");
    expect(getAutomation(database, automation_id)?.workflow_ref).toBe(ISSUE_ENQUEUE_WORKFLOW_REF);
    expect(listAutomationRuns(database, automation_id)[0]?.status).toBe("succeeded");
  });

  test("rescheduling the same Issue replaces the pending schedule instead of running twice", async () => {
    const { database, issue, automation_id, provider, scan } = await scheduled("triage", new Date(NOW.getTime() + 3_600_000).toISOString());
    const again = createIssueEnqueueCron(database, { issue_id: issue.id, next_run_at: NOW.toISOString() });
    expect(again.replaced_schedule_ids).toEqual([automation_id]);
    expect(getAutomation(database, automation_id)?.status).toBe("archived");
    expect(await scan()).toMatchObject({ executed: 1 });
    await waitUntil(() => !isProjectLoopActive("demo", database));
    expect(provider.inputs).toHaveLength(1);
    expect(await scan(new Date(NOW.getTime() + 7_200_000))).toMatchObject({ executed: 0, scanned: 0 });
  });

  test("a missed one-time schedule still runs once when the center comes back", async () => {
    const { database, automation_id, provider, scan } = await scheduled();
    const result = await scan(new Date(NOW.getTime() + 3 * 3_600_000));
    expect(result).toMatchObject({ executed: 1, skipped: 0 });
    await waitUntil(() => !isProjectLoopActive("demo", database));
    expect(provider.inputs).toHaveLength(1);
    expect(getAutomation(database, automation_id)?.status).toBe("archived");
  });

  test("reads a local wall time in the given timezone", async () => {
    const database = await fixture();
    const issue = createIssue(database, { project_id: "demo", status: "triage", title: "Later" });
    const result = createIssueEnqueueCron(database, { issue_id: issue.id, next_run_at: "2026-11-17 09:00", timezone: "Asia/Shanghai" });
    expect(result.next_run_at).toBe("2026-11-17T01:00:00.000Z");
  });

  test("refuses to schedule an Issue that is already running or finished", async () => {
    const database = await fixture();
    const issue = createIssue(database, { project_id: "demo", status: "triage", title: "Done already" });
    database.sqlite.run("update issues set status='done' where id=?", [issue.id]);
    expect(() => createIssueEnqueueCron(database, { issue_id: issue.id, next_run_at: NOW.toISOString() })).toThrow(/只有待分拣或待执行/);
  });

  test("keeps a scheduled Issue with unfinished dependencies queued", async () => {
    const { database, issue, provider, scan } = await scheduled("todo");
    const dependency = createIssue(database, { project_id: "demo", status: "triage", title: "Prerequisite" });
    updateIssue(database, issue.id, { depends_on_issue_ids: [dependency.id], description: `## 依赖\n- Issue #${dependency.id}` });
    expect(await scan()).toMatchObject({ executed: 1 });
    await waitUntil(() => !isProjectLoopActive("demo", database));
    expect(getIssue(database, issue.id)?.status).toBe("todo");
    expect(provider.inputs).toHaveLength(0);
  });

  test("retry after enqueue and before acknowledging the scheduler cannot requeue a reset Issue", async () => {
    const { database, issue, automation_id, executeAutomation, provider } = await scheduled();
    const run = claimDueAutomationRuns(database, NOW).claimed[0]!;
    const input = { database, now: NOW, run, automation: getAutomation(database, automation_id)!,
      trigger: getAutomationTrigger(database, automation_id)! };
    await executeAutomation(input);
    await waitUntil(() => !isProjectLoopActive("demo", database));
    database.sqlite.run("update issues set status='triage' where id=?", [issue.id]);
    await executeAutomation(input);
    expect(getIssue(database, issue.id)?.status).toBe("triage");
    expect(provider.inputs).toHaveLength(1);
  });

  for (const status of ["in_progress", "done", "cancelled", "needs_user", "failed"]) {
    test(`does not restart an Issue already ${status} at the deadline`, async () => {
      const { database, issue, provider, scan } = await scheduled(status);
      expect(await scan()).toMatchObject({ skipped: 1, executed: 0 });
      expect(getIssue(database, issue.id)?.status).toBe(status);
      expect(listIssueRuns(database, issue.id)).toHaveLength(0);
      expect(provider.inputs).toHaveLength(0);
    });
  }
});
