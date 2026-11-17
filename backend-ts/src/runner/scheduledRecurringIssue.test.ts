import { describe, expect, test } from "bun:test";
import { getAutomation, listAutomationRuns } from "../db/repositories/automations.ts";
import { getIssue, listIssueRuns } from "../db/repositories/issues.ts";
import {
  createRecurringSchedule,
  listSchedules,
  setScheduleStatus,
  updateSchedule,
  USER_SCHEDULE_ACTOR
} from "../schedule/scheduleService.ts";
import { createNativeAutomationExecutor } from "./automationRuntime.ts";
import { runDueAutomations } from "./automationScheduler.ts";
import { fixture, FixtureProvider, NOW, waitUntil } from "./automationRuntimeTestFixtures.ts";
import { isProjectLoopActive } from "./projectLoopManager.ts";
import { listRecurringScheduleIssueIDs } from "./scheduledRecurringIssue.ts";

const HOUR = 3_600_000;

async function recurring(expression = "0 11 * * *") {
  const database = await fixture();
  database.sqlite.run("update projects set auto_run=1 where id='demo'");
  const provider = new FixtureProvider();
  const schedule = createRecurringSchedule(database, {
    expression,
    goal: "检查 CI 是否全绿，失败时列出失败用例。",
    project_id: "demo",
    timezone: "UTC",
    title: "每日 CI 巡检"
  }, USER_SCHEDULE_ACTOR, NOW);
  const executeAutomation = createNativeAutomationExecutor({ database, providers: { [provider.id]: provider } });
  const scan = (now: Date) => runDueAutomations({ database, now, executeAutomation });
  return { database, provider, schedule, scan };
}

describe("recurring schedule", () => {
  test("each slot creates one new Issue and runs it through the normal project queue", async () => {
    const { database, provider, schedule, scan } = await recurring();
    expect(schedule).toMatchObject({ expression: "0 11 * * *", kind: "recurring_issue", next_run_at: "2026-07-18T11:00:00.000Z" });

    const results = await Promise.all([scan(new Date(NOW.getTime() + HOUR)), scan(new Date(NOW.getTime() + HOUR))]);
    expect(results.map(item => item.executed).sort()).toEqual([0, 1]);
    await waitUntil(() => !isProjectLoopActive("demo", database));
    const [issueID] = listRecurringScheduleIssueIDs(database, schedule.id);
    const issue = getIssue(database, issueID!)!;
    expect(issue.title).toBe("每日 CI 巡检 · 07-18 11:00");
    expect(issue.description).toContain("检查 CI 是否全绿");
    expect(provider.inputs).toHaveLength(1);
    expect(provider.inputs[0]?.issueId).toBe(issueID);
    expect(listIssueRuns(database, issueID!)).toHaveLength(1);
    expect(getAutomation(database, schedule.id)).toMatchObject({ next_run_at: "2026-07-19T11:00:00.000Z", status: "active" });
  });

  test("skips a slot while the previous Issue from the same schedule is still open", async () => {
    const { database, schedule, scan } = await recurring();
    await scan(new Date(NOW.getTime() + HOUR));
    await waitUntil(() => !isProjectLoopActive("demo", database));
    const [first] = listRecurringScheduleIssueIDs(database, schedule.id);
    database.sqlite.run("update issues set status='needs_user' where id=?", [first!]);

    const next = await scan(new Date("2026-07-19T11:00:00.000Z"));
    expect(next).toMatchObject({ executed: 0, skipped: 1 });
    expect(listRecurringScheduleIssueIDs(database, schedule.id)).toEqual([first!]);
    expect(String(listAutomationRuns(database, schedule.id)[0]?.summary.detail)).toContain(`#${first}`);
  });

  test("after downtime it catches up once and then continues from now, not slot by slot", async () => {
    const { database, schedule, scan } = await recurring();
    const backAt = new Date("2026-07-21T15:00:00.000Z");
    expect(await scan(backAt)).toMatchObject({ executed: 1, skipped: 0 });
    await waitUntil(() => !isProjectLoopActive("demo", database));
    expect(listRecurringScheduleIssueIDs(database, schedule.id)).toHaveLength(1);
    expect(getAutomation(database, schedule.id)?.next_run_at).toBe("2026-07-22T11:00:00.000Z");
  });

  test("rejects schedules that would fire too often or are malformed", async () => {
    const database = await fixture();
    const base = { goal: "x", project_id: "demo", timezone: "UTC", title: "t" };
    expect(() => createRecurringSchedule(database, { ...base, expression: "*/5 * * * *" }, USER_SCHEDULE_ACTOR, NOW)).toThrow(/至少间隔 10 分钟/);
    expect(() => createRecurringSchedule(database, { ...base, expression: "every day" }, USER_SCHEDULE_ACTOR, NOW)).toThrow(/cron 表达式无效/);
    expect(() => createRecurringSchedule(database, { ...base, expression: "0 9 * * *", project_id: "missing" }, USER_SCHEDULE_ACTOR, NOW)).toThrow(/项目/);
  });

  test("pause skips slots; resume recomputes from now; edit revises the template", async () => {
    const { database, schedule } = await recurring();
    setScheduleStatus(database, schedule.id, "paused", USER_SCHEDULE_ACTOR, NOW);
    const resumed = setScheduleStatus(database, schedule.id, "active", USER_SCHEDULE_ACTOR, new Date("2026-07-20T12:00:00.000Z"));
    expect(resumed.next_run_at).toBe("2026-07-21T11:00:00.000Z");
    const edited = updateSchedule(database, schedule.id, { expression: "30 8 * * 1-5", title: "工作日巡检" }, USER_SCHEDULE_ACTOR,
      new Date("2026-07-20T12:00:00.000Z"));
    expect(edited).toMatchObject({ expression: "30 8 * * 1-5", title: "工作日巡检", next_run_at: "2026-07-21T08:30:00.000Z" });
    expect(listSchedules(database, { kind: "recurring_issue" }).map(item => item.id)).toEqual([schedule.id]);
    setScheduleStatus(database, schedule.id, "archived", USER_SCHEDULE_ACTOR, NOW);
    expect(listSchedules(database)).toEqual([]);
    expect(listSchedules(database, { include_archived: true })).toHaveLength(1);
  });
});
