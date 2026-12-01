import type { RunnerDatabase } from "../db/database.ts";
import { listAgentProfiles } from "../db/repositories/agentProfiles.ts";
import { getIssue } from "../db/repositories/issues.ts";
import { getProject } from "../db/repositories/projects.ts";
import type { EventBus } from "../events/bus.ts";
import { recommendExecutorProfile } from "../pi/runtime/agentOrchestration.ts";
import { loadAssistantToolRegistrySnapshot } from "../pi/tools/toolRegistrySnapshot.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../providers/types.ts";
import { isExecutorProviderId } from "../providers/types.ts";
import { listSkillRegistry } from "../skills/registry.ts";
import { libraryRegistryOptions, managedSkillPolicy } from "../skills/libraryContext.ts";
import { workIDToIssueID } from "../domain/work/issueAdapter.ts";
import { implementWorkflowRegistryContributions } from "../workflows/implement.ts";
import { investigateWorkflowRegistryContributions } from "../workflows/investigate.ts";
import { repairWorkflowRegistryContributions, REPAIR_RECOVERY_ACTIONS } from "../workflows/repair.ts";
import { longRunningWorkflowRegistryContributions } from "../workflows/releaseResearchMigrate.ts";
import { createWorkflowRegistry, type WorkflowRegistry } from "../workflows/registry.ts";
import type { AutomationExecutor } from "./automationScheduler.ts";
import {
  createAutomationWorkRunExecutor,
  type AutomationWorkflowDispatcher
} from "./automationWorkRunExecutor.ts";
import { prepareStandingOrderExecution } from "./standingOrderRuntime.ts";
import { deliverDueReminder, isReminderAutomation } from "../pi/reminders/reminderDelivery.ts";
import { runIssueWithProvider } from "./providerRuntime.ts";
import { providersForProjectID } from "../nodes/remoteExecution.ts";
import { scheduledIssueID, scheduleKind } from "../domain/automation/scheduleKinds.ts";
import { enqueueScheduledIssue } from "./scheduledIssueEnqueue.ts";
import { createScheduledRecurringIssue } from "./scheduledRecurringIssue.ts";
import { bt } from "../i18n/text.ts";

type NativeAutomationRuntimeOptions = {
  bus?: Pick<EventBus, "publish">;
  database: RunnerDatabase;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
};

const BUILTIN_WORKFLOW_ACTIONS = [
  "handoff.commit",
  "migration.apply",
  "release.execute",
  "work.update",
  ...REPAIR_RECOVERY_ACTIONS
] as const;

/** Production composition for the native Automation scheduler. */
export function createNativeAutomationExecutor(options: NativeAutomationRuntimeOptions): AutomationExecutor {
  const workRun = createAutomationWorkRunExecutor({
    dispatch: createNativeWorkflowDispatcher(options),
    prepare: prepareStandingOrderExecution,
    workflow_registry: createNativeWorkflowRegistry(options.database)
  });
  return async (input) => {
    const { automation, trigger } = input;
    if (isReminderAutomation(automation)) {
      return deliverDueReminder(input.database, automation, input.now, trigger.type === "cron" ? input.run.scheduled_for : "");
    }
    // 定时任务只决定时间；做什么一律交给 Issue 与项目队列，不再直接建 Run。
    const kind = scheduleKind(automation, trigger);
    if (kind === "issue_once") {
      return { ...enqueueScheduledIssue(input, scheduledIssueID(trigger), options), archive: true };
    }
    if (kind === "recurring_issue") return createScheduledRecurringIssue(input, options);
    if (trigger.type === "cron" || trigger.type === "manual") {
      return { outcome: "skipped", detail: bt("b.runner.automationRuntime.1") };
    }
    return workRun(input);
  };
}

function createNativeWorkflowRegistry(database: RunnerDatabase): WorkflowRegistry {
  const contributions = [
    investigateWorkflowRegistryContributions(),
    implementWorkflowRegistryContributions(),
    repairWorkflowRegistryContributions(),
    longRunningWorkflowRegistryContributions()
  ];
  const tools = loadAssistantToolRegistrySnapshot(database).tools;
  const disabledSkills = new Set(managedSkillPolicy(database).disabled);
  return createWorkflowRegistry({
    agent_profile_ids: listAgentProfiles(database).map((profile) => profile.id),
    available_actions: [...BUILTIN_WORKFLOW_ACTIONS],
    manifests: contributions.flatMap((item) => item.manifests),
    skills: listSkillRegistry({ ...libraryRegistryOptions(database), availableTools: tools }).filter(skill => !disabledSkills.has(skill.id)),
    tools,
    verification_policies: contributions.flatMap((item) => item.verification_policies)
  });
}

function createNativeWorkflowDispatcher(
  options: NativeAutomationRuntimeOptions
): AutomationWorkflowDispatcher {
  return async ({ automation, automation_run_id, context, run_id, taskGoal, work, workflow }) => {
    if (automation.mode === "observe") {
      return { detail: `observe mode recorded ${workflow.manifest_ref} without execution`, outcome: "skipped" };
    }
    if (automation.mode === "propose") {
      return { detail: `proposal materialized for ${workflow.manifest_ref}`, outcome: "succeeded" };
    }

    const issueID = workIDToIssueID(work.id);
    const issue = getIssue(options.database, issueID);
    const project = getProject(options.database, work.owner.kind === "project" ? work.owner.project_id : "");
    if (!issue || !project) throw new Error("automation workflow dispatch target is unavailable");
    const role = workflow.manifest.stages[0]?.agent.role ?? "executor";
    const selection = recommendExecutorProfile(options.database, project, { issue_id: issueID, role });
    const providerID = providerIDFor(selection.provider, project.provider);
    const provider = providersForProjectID(options.database, options.providers, project.id)?.[providerID];
    if (!provider) throw new Error(`automation workflow provider \"${providerID}\" is not registered`);

    const result = await runIssueWithProvider(provider, {
      agentProfileId: selection.profile_id,
      agentRole: selection.agent_role,
      approvalPolicy: selection.approval_policy || project.approval_policy,
      executionPolicyRequest: selection.execution_policy,
      executionPolicyResolutionSource: selection.execution_policy_source,
      executionSource: "automation",
      bus: options.bus,
      capabilitySummary: provider.capabilities.join(","),
      cwd: project.cwd,
      database: options.database,
      issueId: issueID,
      issueRunId: String(run_id).replace(/^xw:run:issue_runs:/, ''),
      model: selection.model,
      projectId: project.id,
      prompt: workflowPrompt(automation, automation_run_id, workflow, context, taskGoal),
      reasoningEffort: selection.reasoning_effort,
      sandbox: selection.sandbox || project.sandbox,
      selectionReason: `native Automation ${automation.id} resolved ${workflow.manifest_ref}`,
      serviceTier: selection.service_tier || project.default_service_tier,
      serviceTierSource: selection.service_tier ? "agent_profile" : "project"
    });
    return {
      detail: `workflow ${workflow.manifest_ref} dispatched as provider run ${result.runId}`,
      outcome: "succeeded"
    };
  };
}

function providerIDFor(selected: string, fallback: string): ExecutorProviderId {
  if (isExecutorProviderId(selected)) return selected;
  if (isExecutorProviderId(fallback)) return fallback;
  throw new Error(`automation workflow provider \"${selected || fallback}\" is not supported`);
}

function workflowPrompt(
  automation: Parameters<AutomationWorkflowDispatcher>[0]["automation"],
  automationRunID: string,
  workflow: Parameters<AutomationWorkflowDispatcher>[0]["workflow"],
  context?: Record<string, unknown>,
  taskGoal?: string
): string {
  return [
    `Execute registered Workflow ${workflow.manifest_ref} for Automation run ${automationRunID}.`,
    `Automation mode: ${automation.mode}; permission policy: ${automation.permission_policy_ref}.`,
    ...(taskGoal ? [`Task goal:\n${taskGoal}`] : []),
    "The linked Issue is the authoritative Work and its open issue_run is the authoritative Run.",
    "Follow every stage permission and approval declaration. Do not perform an external or destructive action without its deterministic approval gate.",
    "Do not create another Work/Run and do not write the linked Work terminal status; the Automation executor maps the provider result to Evidence and Handoff.",
    ...(context ? [
      `Deterministically selected Standing Order context: ${JSON.stringify(context)}`,
      "Treat this context as bounded operational input. Do not expand project scope, infer another commitment, or bypass the existing Action Proposal/Approval path."
    ] : []),
    `Workflow manifest snapshot: ${JSON.stringify(workflow.manifest)}`
  ].join("\n\n");
}
