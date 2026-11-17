import type { RunnerDatabase } from "../db/database.ts";
import {
  claimDueAutomationRuns,
  completeAutomationRun,
  failAutomationRun,
  skipAutomationRun,
  type ClaimedAutomationRun
} from "../db/repositories/automationScheduler.ts";
import { getAutomation, getAutomationTrigger, transitionAutomationStatus } from "../db/repositories/automations.ts";
import type { AutomationDefinition, VersionedAutomationTrigger } from "../domain/automation/contracts.ts";

// archive：一次性定时任务执行完（成功或跳过）后自动归档，列表不再堆积。
type AutomationExecutionResult = { archive?: boolean; detail?: string; outcome?: "skipped" | "succeeded" } | void;
export type AutomationExecutor = (input: {
  automation: AutomationDefinition;
  run: ClaimedAutomationRun;
  trigger: VersionedAutomationTrigger;
  database: RunnerDatabase;
  now: Date;
}) => Promise<AutomationExecutionResult>;

export type AutomationSchedulerResult = {
  deadLettered: number;
  executed: number;
  failed: number;
  scanned: number;
  skipped: number;
};

type AutomationSchedulerInput = {
  database: RunnerDatabase;
  executeAutomation?: AutomationExecutor;
  limit?: number;
  now?: Date;
};

// The loop only activates native Automation definitions when a governed executor is
// registered. Legacy scheduler carriers remain their own authorities through W0.
export async function runDueAutomations(input: AutomationSchedulerInput): Promise<AutomationSchedulerResult> {
  if (!input.executeAutomation) return { deadLettered: 0, executed: 0, failed: 0, scanned: 0, skipped: 0 };
  const now = input.now ?? new Date();
  const due = claimDueAutomationRuns(input.database, now, input.limit);
  const result: AutomationSchedulerResult = {
    deadLettered: due.dead_lettered,
    executed: 0,
    failed: 0,
    scanned: due.claimed.length,
    skipped: due.skipped_misfires
  };
  for (const run of due.claimed) {
    const automation = getAutomation(input.database, run.automation_id);
    const trigger = automation && getAutomationTrigger(input.database, run.automation_id, run.trigger_version);
    if (!automation || !trigger || automation.status !== "active") {
      failAutomationRun(input.database, run, now, new Error("automation definition or trigger is unavailable"));
      result.failed += 1;
      continue;
    }
    try {
      const output = await input.executeAutomation({ automation, database: input.database, now, run, trigger });
      let finished = false;
      if (output?.outcome === "skipped") {
        finished = skipAutomationRun(input.database, run, now, output.detail);
        if (finished) result.skipped += 1;
      } else {
        finished = completeAutomationRun(input.database, run, now, output?.detail);
        if (finished) result.executed += 1;
      }
      if (finished && output?.archive) archiveFinishedAutomation(input.database, run.automation_id, now);
    } catch (error) {
      const outcome = failAutomationRun(input.database, run, now, error);
      if (outcome === "dead_lettered") result.deadLettered += 1;
      if (outcome !== "stale") result.failed += 1;
    }
  }
  return result;
}

function archiveFinishedAutomation(database: RunnerDatabase, id: AutomationDefinition["id"], now: Date): void {
  const current = getAutomation(database, id);
  if (!current || current.status === "archived") return;
  try {
    transitionAutomationStatus(database, id, {
      expected_revision: current.revision,
      status: "archived",
      audit: {
        actor_id: "automation-scheduler",
        actor_kind: "system",
        correlation_id: `automation-finished:${id}`,
        event_id: `automation-event:finished:${crypto.randomUUID()}`,
        gate: { authority: "deterministic_policy", decision: "allow", policy_ref: "schedule-once-finished:v1" },
        occurred_at: now.toISOString(),
        reason: "one-time schedule finished"
      }
    });
  } catch {
    // 同时有人改了定义（revision 冲突）时保留原状态，下次由用户处理。
  }
}
