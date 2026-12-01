import { type SystemRestartAuditEvent, scheduleSystemRestart } from "../system/systemRestartApi.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../../providers/types.ts";
import type { EventBus } from "../../events/bus.ts";
import type { ProjectLoopRuntime, ProjectLoopStartOptions } from "../../runner/projectLoopManager.ts";
import type { RunnerConfig } from "../../config/env.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { sessionProviderID, sessionProviderSessionID, latestSessionTurnID, persistSteeredSession, requestIssueAcceptanceAction, updateExecutorIssue, createWorkflowIssue, requiredPayloadText, parsePayload, issueCreatePayload, enqueueIssueAndStartAutoRun, positivePayloadID, updateIssueStatusesAndStartAutoRun, positiveIDList, issueStatusUpdateInput, lookupIssueStatus, replyDraftPayload, actionPayload, positiveInputID } from "./piActionDispatchHandlers.ts";
import { providersForProjectID } from "../../nodes/remoteExecution.ts";
import { cleanString, objectValue, stringArray } from "../../util/values.ts";
import { createRouter } from "../router.ts";
import { registerWorkRoutes } from "../work/workApi.ts";
import { registerRunRoutes } from "../work/runApi.ts";
import type { ToolPermission } from "../../pi/tools/toolProviderEnvelope.ts";
import type { PiAction } from "../../db/repositories/pi.ts";
import { appendRunMemoryPrompt } from "../../pi/memory/runMemoryContext.ts";
import { getIssue, listIssueRuns } from "../../db/repositories/issues.ts";
import { assertWorkspaceWaitSessionControl } from "../../db/repositories/workspaceWaits.ts";
import { getAgentSession } from "../../db/repositories/agentSessions.ts";
import { isAutoAdoptActor, adoptSkillCandidate, SKILL_CANDIDATE_ACTION } from "../../skills/business/skillCandidates.ts";
import { authorizedBusinessSkills } from "../../skills/business/skillGrants.ts";
import { grantAdoptedSkillAutonomy } from "./piAutonomyDecisions.ts";
import { executeSkillRun, SKILL_RUN_ACTION } from "../../skills/business/skillRun.ts";
import { executeMcpServerInstall, MCP_SERVER_INSTALL_ACTION } from "../../pi/mcp/mcpInstallProposal.ts";
import { normalizeHostShellRequest, runHostShellCommand } from "../../pi/tools/hostShell.ts";
import { writePiNotificationPreference } from "../../pi/notifications/notificationPreferenceService.ts";
import { reviewHumanIssue } from "../../domain/review/humanReview.ts";
import { updateRunnerSettings } from "../settings/runnerSettingsApi.ts";
import { materializeIssueBatch } from "../../pi/runnerTools/issueBatchProposal.ts";
import { invokeReadOnlyAssistantTool } from "../../pi/tools/readOnlyToolInvocation.ts";
import { callMcpTool } from "../../pi/mcp/mcpToolCall.ts";
import { cancelIssueCompletionWatchAction, createIssueCompletionWatchAction, type IssueCompletionWatchCancelInput, type IssueCompletionWatchCreateInput } from "../../pi/runnerTools/issueCompletionWatchActions.ts";
import { dispatchNeedsUserEscalation } from "../../notifications/piNeedsUserAction.ts";
import { dispatchSupervisorPiAction } from "./piSupervisorActionDispatch.ts";
import { enqueueInboxReplySend, isInboxReplyPayload } from "../../pi/inbox/inboxReplySend.ts";
import { askUserActionResult, createMemoryFromAction, createReminderFromAction, createWatchThreadFromAction, noActionResult } from "../../pi/actions/nonIssueProposalActions.ts";
import { cancelScheduleFromPayload, createIssueEnqueueCron, createRecurringScheduleFromPayload } from "../../pi/runnerTools/runnerIssueScheduleActions.ts";
import { applyIssueStateRepair } from "../../pi/issues/issueStateManager.ts";
import { approveImReplyDraft, createImReplyDraft } from "../../db/repositories/imReplyOutbox.ts";
import { createIssueComment } from "../../db/repositories/issueEvents.ts";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { deleteIssues } from "../../db/repositories/issueActions.ts";
import { executeSoulProposal } from "../../pi/tools/soulProposalTool.ts";
import { executeMemoryMutation } from "../../pi/memory/memoryMutationTools.ts";
import { bt } from "../../i18n/text.ts";
export { hasPiActionDispatcher } from "./piActionDispatchHandlers.ts";

export type ProjectLoopStarter = (
  runtime: ProjectLoopRuntime,
  projectID: string,
  options?: ProjectLoopStartOptions
) => void;

export type PiActionDispatchContext = {
  auditSystemRestart?: (event: SystemRestartAuditEvent) => void;
  bus?: Pick<EventBus, "publish">;
  config?: RunnerConfig;
  database: RunnerDatabase;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
  restartDelayMs?: number;
  restartProcess?: () => void;
  startProjectLoop?: ProjectLoopStarter;
  supervisorManaged?: boolean;
};

export async function dispatchWorkControlAction(
  context: PiActionDispatchContext,
  action: PiAction,
  payload: Record<string, unknown>
): Promise<unknown> {
  const operation = action.action_type.slice("work.".length);
  const router = createRouter();
  registerWorkRoutes(router, { database: context.database, providers: context.providers });
  const audit = controlAudit(action, payload);
  let path = "/api/works";
  let method: "PATCH" | "POST" = "POST";
  let body: Record<string, unknown>;
  if (operation === "create") {
    body = {
      audit,
      ...(Array.isArray(payload.depends_on_issue_ids) ? { depends_on_issue_ids: payload.depends_on_issue_ids } : {}),
      goal: payload.goal,
      project_id: payload.project_id || action.project_id,
      status: payload.status || "triage",
      title: payload.title,
      type: "engineering_task"
    };
  } else {
    const workID = requiredPayloadText(payload, "work_id");
    path = `/api/works/${encodeURIComponent(workID)}`;
    if (operation === "update") {
      method = "PATCH";
      body = {
        audit,
        expected_revision: payload.expected_revision,
        ...(payload.goal === undefined ? {} : { goal: payload.goal }),
        ...(payload.title === undefined ? {} : { title: payload.title })
      };
    } else {
      path += `/actions/${operation}`;
      body = { audit, expected_revision: payload.expected_revision };
    }
  }
  return await callControlRoute(router, path, method, body, "Work control");
}

export async function dispatchRunControlAction(
  context: PiActionDispatchContext,
  action: PiAction,
  payload: Record<string, unknown>
): Promise<unknown> {
  const runID = requiredPayloadText(payload, "run_id");
  const operation = action.action_type.slice("run.".length);
  const router = createRouter();
  registerRunRoutes(router, { database: context.database, providers: context.providers });
  return await callControlRoute(
    router,
    `/api/runs/${encodeURIComponent(runID)}/actions/${operation}`,
    "POST",
    {
      audit: controlAudit(action, payload),
      ...(payload.expected_attempt_revision === undefined
        ? {}
        : { expected_attempt_revision: payload.expected_attempt_revision }),
      expected_revision: payload.expected_revision,
      ...(cleanString(payload.prompt) === "" ? {} : { prompt: cleanString(payload.prompt) })
    },
    "Run control"
  );
}

export function controlAudit(action: PiAction, payload: Record<string, unknown>): Record<string, unknown> {
  return {
    actor: { id: action.approved_by || action.decided_by || "user", kind: "user" },
    correlation_id: action.conversation_id || action.id,
    event_id: `pi-action-control:${action.id}`,
    occurred_at: new Date().toISOString(),
    reason: cleanString(payload.reason) || action.rationale || `approved ${action.action_type}`
  };
}

export async function callControlRoute(
  router: ReturnType<typeof createRouter>,
  path: string,
  method: "PATCH" | "POST",
  body: Record<string, unknown>,
  label: string
): Promise<unknown> {
  const response = await router.handle(new Request(`http://pi-action.internal${path}`, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method
  }));
  const result = await response.json().catch(() => ({ message: `${label} returned non-JSON` }));
  if (!response.ok) {
    const message = result && typeof result === "object" && !Array.isArray(result)
      ? cleanString((result as Record<string, unknown>).message)
      : "";
    throw new Error(message || `${label} failed with HTTP ${response.status}`);
  }
  return result;
}

export function toolPermission(value: unknown): ToolPermission {
  const permission = cleanString(value);
  if (permission === "read" || permission === "write" || permission === "dangerous") return permission;
  return "dangerous";
}

export async function steerSession(
  context: PiActionDispatchContext,
  payload: Record<string, unknown>
): Promise<unknown> {
  const providerID = sessionProviderID(payload);
  const sessionID = sessionProviderSessionID(payload);
  const prompt = cleanString(payload.prompt);
  if (prompt === "") throw new Error("prompt is required");
  const session = getAgentSession(context.database, `${providerID}:${sessionID}`);
  const sessionIssue = session?.issue_id ? getIssue(context.database, session.issue_id) : null;
  const provider = providersForProjectID(context.database, context.providers, sessionIssue?.project_id ?? "")?.[providerID];
  if (!provider?.sendSessionMessage) throw new Error(bt("b.http.pi.piActionDispatch.1", { providerID }));
  assertWorkspaceWaitSessionControl(context.database, providerID, sessionID);
  const run = session?.issue_id ? listIssueRuns(context.database, session.issue_id).at(-1) : undefined;
  const memoryPrompt = run?.ended_at === "" && run.provider === providerID && run.provider_session_id === sessionID
    ? appendRunMemoryPrompt(context.database, session!.issue_id, run.id, prompt, "recovery") : prompt;
  const result = await provider.sendSessionMessage({
    mode: "steer",
    prompt: memoryPrompt,
    sessionId: sessionID,
    turnId: latestSessionTurnID(context.database, providerID, sessionID, payload)
  });
  persistSteeredSession(context.database, providerID, sessionID, result.turn_id);
  return result;
}

export async function dispatchPiAction(
  context: PiActionDispatchContext,
  action: PiAction
): Promise<unknown> {
  const payload = parsePayload(action);
  switch (action.action_type) {
    case "issue.create":
      return Array.isArray(payload.batch_items)
        ? materializeIssueBatch(context.database, payload)
        : createIssue(context.database, issueCreatePayload(payload));
    case "issue.enqueue":
      return enqueueIssueAndStartAutoRun(context, action, positivePayloadID(payload, "issue_id"));
    case "issue.cancel":
      return await updateIssueStatusesAndStartAutoRun(context, action, {
        issue_ids: positiveIDList(payload.issue_ids),
        reason: cleanString(payload.reason) || cleanString(action.rationale) || bt("b.http.pi.piActionDispatch.2"),
        status: "cancelled"
      });
    case "issue.delete":
      return deleteIssues(context.database, positiveIDList(payload.issue_ids));
    case "issue.status_update":
      return await updateIssueStatusesAndStartAutoRun(context, action, issueStatusUpdateInput(payload));
    case "notification.preference.update":
      return writePiNotificationPreference(context.database, {
        ...payload,
        conversation_id: cleanString(payload.conversation_id) || action.conversation_id,
        policy_kind: "user_preference",
        project_id: cleanString(payload.project_id) || action.project_id,
        run_group_id: cleanString(payload.run_group_id)
      });
    case "human_review.respond":
      return await reviewHumanIssue(
        context.database,
        positivePayloadID(payload, "issue_id"),
        payload,
        { bus: context.bus, providers: context.providers }
      );
    case "issue.status_lookup":
      return lookupIssueStatus(context.database, payload);
    case "runner.settings_update":
      return await updateRunnerSettings(context, payload);
    case "system.restart": {
      const result = scheduleSystemRestart({
        audit: context.auditSystemRestart,
        providers: context.providers,
        restartDelayMs: context.restartDelayMs,
        restartProcess: context.restartProcess,
        supervisorManaged: context.supervisorManaged
      });
      if (!result) throw new Error(bt("b.http.pi.piActionDispatch.3"));
      return result;
    }
    case "message.reply_draft":
      return createImReplyDraft(context.database, replyDraftPayload(payload, action));
    case "message.reply_send":
      // TD-1 7.3：Inbox 来源的回复走来源插件 outbox（用户已批准该动作）。
      if (isInboxReplyPayload(payload)) return enqueueInboxReplySend(context.database, action, payload);
      return approveImReplyDraft(context.database, createImReplyDraft(
        context.database,
        replyDraftPayload(payload, action)
      ).id);
    case "issue.schedule_enqueue":
      return createIssueEnqueueCron(context.database, payload);
    case "schedule.recurring_create":
      return createRecurringScheduleFromPayload(context.database, payload);
    case "schedule.cancel":
      return cancelScheduleFromPayload(context.database, payload);
    case "ask_user":
      return askUserActionResult(action, payload);
    case "watch_thread":
      return createWatchThreadFromAction(context.database, action, payload);
    case "reminder.create":
      return createReminderFromAction(context.database, action, payload);
    case "memory.create":
      return createMemoryFromAction(context.database, action, payload);
    case "no_action":
      return noActionResult(action, payload);
    case "issue_completion_watch.create":
      return createIssueCompletionWatchAction(context.database, payload as IssueCompletionWatchCreateInput);
    case "issue_completion_watch.cancel":
      return cancelIssueCompletionWatchAction(context.database, payload as IssueCompletionWatchCancelInput);
    case "issue.comment":
      return createIssueComment(context.database, positivePayloadID(payload, "issue_id"), payload);
    case "issue.state_repair":
      return applyIssueStateRepair(context.database, actionPayload(action, payload));
    case "issue.acceptance_request":
      return await requestIssueAcceptanceAction(context, action, payload);
    case "agent.executor_assign":
      return await updateExecutorIssue(context.database, action, payload);
    case "agent.workflow_request":
      return createWorkflowIssue(context, action, payload);
    case "needs_user.escalate":
      return dispatchNeedsUserEscalation(context, action, payload);
    case "issue.retry":
    case "issue.retry_after":
    case "issue.supervisor_decision":
    case "session.resume_followup":
      return await dispatchSupervisorPiAction(context, action, payload);
    case "session.steer":
      return await steerSession(context, payload);
    case "run.interrupt":
    case "run.resume":
    case "run.retry":
      return await dispatchRunControlAction(context, action, payload);
    case "work.create":
    case "work.update":
    case "work.enqueue":
    case "work.retry":
    case "work.cancel":
      return await dispatchWorkControlAction(context, action, payload);
    case "memory.update":
      return executeMemoryMutation(context.database, "update", payload);
    case "memory.forget":
      return executeMemoryMutation(context.database, "forget", payload);
    case "soul.update":
      return executeSoulProposal(context.database, payload);
    case "host.shell_exec":
      return await runHostShellCommand(normalizeHostShellRequest(payload));
    case MCP_SERVER_INSTALL_ACTION:
      return await executeMcpServerInstall(context.database, payload);
    // ADR-XW-0101：候选技能「留下」与按技能办。两者都在执行时重新校验，不信任 payload 里的授权。
    case SKILL_CANDIDATE_ACTION: {
      const actor = cleanString(action.approved_by) || cleanString(action.decided_by) || "user";
      const adopted = await adoptSkillCandidate(context.database, payload, actor);
      // 用户 2026-11-19 定：留下的技能直接办。只在用户点「留下」时授权（玄武自动生效的修订不扩大放权）。
      const installed = authorizedBusinessSkills(context.database).find((item) => item.skill.key === adopted.skill_key);
      if (installed && adopted.granted === true && !isAutoAdoptActor(actor)) {
        grantAdoptedSkillAutonomy(context.database, { id: installed.skill.id, actions: installed.actions }, actor);
      }
      return adopted;
    }
    case SKILL_RUN_ACTION:
      // 派活：建任务并按 start 开工（用户 2026-11-19 定：留下的技能直接办，自动执行也一样）。
      return await executeSkillRun(context.database, payload, action.id, undefined, {
        createIssue: (input) => createIssue(context.database, issueCreatePayload(input)),
        enqueue: (issueId) => { enqueueIssueAndStartAutoRun(context, action, issueId); }
      });
    case "mcp.tool.call":
      return callMcpTool({
        auditContext: {
          conversationID: action.conversation_id,
          delegationID: action.delegation_id,
          heartbeatID: action.heartbeat_id,
          issueID: action.issue_id || undefined,
          projectID: action.project_id,
          source: action.source || "pi_action_dispatch"
        },
        capabilityID: requiredPayloadText(payload, "capability_id"),
        db: context.database,
        input: objectValue(payload.input),
        registry: { database: context.database },
        timeoutMs: positiveInputID(payload.timeout_ms) || undefined
      });
    case "assistant.tool.call":
      return await invokeReadOnlyAssistantTool({
        auditContext: {
          conversationID: action.conversation_id,
          delegationID: action.delegation_id,
          heartbeatID: action.heartbeat_id,
          issueID: action.issue_id || undefined,
          projectID: action.project_id,
          source: action.source || "pi_action_dispatch"
        },
        db: context.database,
        input: objectValue(payload.input),
        manifestDirs: stringArray(payload.manifest_dirs),
        maxPermission: toolPermission(payload.permission),
        projectID: action.project_id,
        providerID: requiredPayloadText(payload, "provider_id"),
        toolName: requiredPayloadText(payload, "tool_name")
      });
    default:
      throw new Error(`unsupported PI action type: ${action.action_type}`);
  }
}
