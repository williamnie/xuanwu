import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { PiRunnerActionLayer } from "./runnerActions.ts";
import { positiveNumber, optionalString, issueQueryScope, objectOptions, positiveID, requiredText, repoContextPack, evidenceList, relevantFile, textList, skillIntentList, mcpCapabilityList, evidenceValue } from "./runnerActionToolSchemas.ts";
import { issueStateDiagnoseTool, issueStateRepairTool, completionWatchCreateTool } from "./runnerContextTools.ts";
import { actionTool } from "./runnerActionToolResult.ts";

export function issueActionTools(actions: PiRunnerActionLayer): ToolDefinition[] {
  return [
    actionTool("issue_list", "Issue List", "List runner issues through the action layer. Use scope=global for runner-wide questions and scope=project with project_id for one Project. Returns at most 25 items (default 20); total and status_counts always cover every match, so filter by status to see the rest.",
      Type.Object({ limit: Type.Optional(positiveNumber), project_id: optionalString, scope: issueQueryScope, status: optionalString }, objectOptions),
      actions.listIssues),
    actionTool("issue_status_summary", "Issue Status Summary",
      "Return compact issue counts by status. For unqualified questions like how many issues are unfinished, use scope=global. Use scope=project with project_id only when the current user turn explicitly names that Project.",
      Type.Object({ project_id: optionalString, scope: issueQueryScope, status: optionalString }, objectOptions), actions.issueStatusSummary),
    actionTool("issue_execution_status", "Issue Execution Status",
      "Return compact Run and PI acceptance status for one issue without raw logs. Check completion.retry_recommended before proposing retry.",
      Type.Object({ id: positiveID }, objectOptions), actions.issueExecutionStatus),
    actionTool("issue_acceptance_request", "Issue Acceptance Request",
      "Request issue-scoped PI semantic acceptance for an ended Run in in_progress or needs_user without an open human review. If a review is open, use human_review_response. Explicit human acceptance of a needs_user delivery should be recorded through human_review_request_create(kind=acceptance) and human_review_response, not as a request for further verification. PI reads current facts before deciding; this tool does not force done or start a new Run.",
      Type.Object({ issue_id: positiveID, rationale: optionalString }, objectOptions),
      actions.requestIssueAcceptanceAction),
    actionTool("issue_read", "Issue Read", "Read one runner Issue with its full body, dependency readiness, compact Run state, recent events, and current PI decision state.",
      Type.Object({ id: positiveID }, objectOptions), actions.readIssue),
    actionTool("human_review_response", "Human Review Response",
      "Answer the current open human review. For decision/risk_acceptance, accept records the requested choice or authorization and re-runs PI acceptance, which may continue execution; it is not delivery acceptance. For acceptance, accept accepts the current delivery as-is. request_changes immediately continues the same Provider Session in a new Run/Turn. Supplying authorization, budget, credentials-ready state, installation details, or other requested information must never be treated as accepting an incomplete delivery. Never replace this with issue_status_update.",
      Type.Object({
        action: Type.Union([
          Type.Literal("accept"),
          Type.Literal("request_changes"),
          Type.Literal("reject")
        ]),
        comment: optionalString,
        issue_id: positiveID,
        review_request_id: requiredText,
        review_revision: positiveID
      }, objectOptions), actions.respondToHumanReview),
    actionTool("issue_create_proposal", "Issue Create Proposal",
      "Create a new issue. project_id identifies the destination Project.",
      Type.Object({
        description: requiredText,
        depends_on_issue_ids: Type.Optional(Type.Array(positiveID)),
        project_id: optionalString,
        rationale: optionalString,
        title: optionalString,
        context_pack: repoContextPack,
        evidence: evidenceList,
        relevant_files: Type.Optional(Type.Array(relevantFile)),
        proposed_changes: textList,
        acceptance_criteria: textList,
        validation: textList,
        open_questions: textList,
        required_skill_intents: skillIntentList,
        recommended_skill_intents: skillIntentList,
        required_mcp_capabilities: mcpCapabilityList,
        recommended_mcp_capabilities: mcpCapabilityList
      }, objectOptions), actions.createIssueProposal),
    actionTool("issue_create_batch_proposal", "Issue Create Batch Proposal",
      "Create one audited proposal containing 2-40 detailed triage issues. project_id identifies the destination Project. Use stable local refs in depends_on_refs; this tool never enqueues the created issues.",
      Type.Object({
        items: Type.Array(Type.Object({
          acceptance_criteria: Type.Array(requiredText, { minItems: 1 }),
          context_pack: repoContextPack,
          depends_on_refs: Type.Optional(Type.Array(requiredText)),
          description: requiredText,
          evidence: Type.Array(evidenceValue, { minItems: 1 }),
          open_questions: textList,
          proposed_changes: Type.Array(requiredText, { minItems: 1 }),
          recommended_mcp_capabilities: mcpCapabilityList,
          recommended_skill_intents: skillIntentList,
          ref: Type.String({ minLength: 1, maxLength: 64, pattern: "^[A-Za-z0-9][A-Za-z0-9._-]*$" }),
          relevant_files: Type.Optional(Type.Array(relevantFile)),
          required_mcp_capabilities: mcpCapabilityList,
          required_skill_intents: skillIntentList,
          title: Type.String({ minLength: 1, maxLength: 50, pattern: "\\S" }),
          validation: Type.Array(requiredText, { minItems: 1 })
        }, objectOptions), { minItems: 2, maxItems: 40 }),
        project_id: optionalString,
        rationale: optionalString
      }, objectOptions), actions.createIssueBatchProposal),
    actionTool("issue_cancel", "Issue Cancel",
      "Cancel one or more explicitly requested issues. Use this when the user says the issues will not be done or asks to move them to cancelled; active Runs are interrupted through the canonical Runner cancellation path.",
      Type.Object({
        issue_ids: Type.Array(positiveID, { minItems: 1, maxItems: 40 }),
        rationale: optionalString
      }, objectOptions), actions.cancelIssues),
    actionTool("issue_delete", "Issue Delete",
      "Permanently delete 1-40 explicit, non-running issues from one project. This is irreversible, requires user approval, and never deletes a project or repository files.",
      Type.Object({
        issue_ids: Type.Array(positiveID, { minItems: 1, maxItems: 40 }),
        reason: requiredText
      }, objectOptions), actions.deleteIssues),
    actionTool("issue_status_update", "Issue Status Update",
      "Move one or more explicit issues through the canonical Runner status contract. Supports every Issue status, validates the current transition, interrupts active providers when required, queues execution for in_progress, and routes done claims to Completion Card plus issue-scoped PI semantic acceptance (except explicit human completion overrides from failed -> done). When the user asks to pause or stop running an in_progress issue without cancelling it, move it to triage (never todo, because todo re-enqueues execution immediately).",
      Type.Object({
        error: optionalString,
        issue_ids: Type.Array(positiveID, { minItems: 1, maxItems: 40 }),
        reason: requiredText,
        status: Type.Union([
          Type.Literal("triage"),
          Type.Literal("todo"),
          Type.Literal("in_progress"),
          Type.Literal("needs_user"),
          Type.Literal("done"),
          Type.Literal("failed"),
          Type.Literal("cancelled")
        ])
      }, objectOptions), actions.updateIssueStatuses),
    issueStateDiagnoseTool(actions),
    issueStateRepairTool(actions),
    actionTool("issue_comment", "Issue Comment", "Add a low-risk agent comment to an issue.",
      Type.Object({ body: requiredText, issue_id: positiveID }, objectOptions), actions.commentIssue),
    actionTool("issue_enqueue_proposal", "Issue Enqueue Proposal",
      "Enqueue an issue when the user asks to run now; delegated Runner Chat can execute this directly.",
      Type.Object({ issue_id: positiveID, rationale: optionalString }, objectOptions), actions.enqueueIssueProposal),
    actionTool("issue_enqueue_batch_triage", "Issue Enqueue Batch Triage",
      "Batch-enqueue all matching status=triage issues in the requested/default Runner issue project when Supervisor understands the user wants a batch start; execution remains serial.",
      Type.Object({
        issue_ids: Type.Optional(Type.Array(positiveID)),
        project_id: optionalString,
        rationale: optionalString,
        user_phrase: requiredText
      }, objectOptions), actions.enqueueBatchTriageIssues),
    actionTool("issue_enqueue_next_triage", "Issue Enqueue Next Triage",
      "Select and enqueue exactly one next triage issue in the requested/default Runner issue project when the user asks to continue the next/current-group task.",
      Type.Object({ project_id: optionalString, rationale: optionalString }, objectOptions), actions.enqueueNextTriageIssue),
    actionTool("schedule_create", "Schedule Create",
      "Create one schedule. Pick when: at (one time; RFC3339 with offset, or local wall time like '2026-11-30 18:00' in timezone, default the user's timezone) OR cron (5-field, e.g. '0 9 * * 1-5' = weekdays 09:00; at least 10 minutes apart). Pick what: " +
      "remind = at that time only notify the user themself (no Issue, no agent run); needs title (what to remind), optional note; use for '6 点提醒我…', 'remind me…', '每周五提醒我…'. " +
      "run_issue = at that time enqueue one existing triage/todo Issue (issue_id; at only; rescheduling the same Issue replaces its pending schedule). " +
      "new_issue = on each cron slot create a new Issue in project_id from title (at most 36 characters) + goal and enqueue it (cron only; a slot is skipped while the previous one is still open). " +
      "Claim success only after this tool returns.",
      Type.Object({
        at: optionalString,
        cron: optionalString,
        goal: optionalString,
        issue_id: Type.Optional(positiveID),
        name: optionalString,
        note: optionalString,
        project_id: optionalString,
        rationale: optionalString,
        timezone: optionalString,
        title: optionalString,
        what: Type.Union([Type.Literal("remind"), Type.Literal("run_issue"), Type.Literal("new_issue")])
      }, objectOptions), actions.createSchedule),
    actionTool("schedule_list", "Schedule List",
      "List schedules created by schedule_create (reminders, one-time Issue runs, recurring new Issues) with next_run_at and the latest run result: status, detail, attempts, next_retry_at. Read this before rescheduling, retrying, or answering what is scheduled; never re-enqueue an Issue whose schedule is still queued or retrying.",
      Type.Object({
        include_archived: Type.Optional(Type.Boolean()),
        issue_id: Type.Optional(positiveID),
        kind: optionalString,
        project_id: optionalString
      }, objectOptions), actions.listSchedules),
    actionTool("schedule_cancel", "Schedule Cancel",
      "Cancel (archive) one schedule by schedule_id from schedule_list. Use when the user no longer wants a pending one-time or recurring schedule.",
      Type.Object({ reason: optionalString, schedule_id: requiredText }, objectOptions), actions.cancelSchedule),
    completionWatchCreateTool(actions),
    actionTool("issue_completion_watch_list", "Issue Completion Watch List",
      "Read active or selected persistent issue completion watches. Use watch_id to inspect one watch.",
      Type.Object({
        limit: Type.Optional(positiveNumber),
        project_id: optionalString,
        status: optionalString,
        watch_id: optionalString
      }, objectOptions), actions.listIssueCompletionWatches),
    actionTool("issue_completion_watch_cancel", "Issue Completion Watch Cancel",
      "Cancel one active persistent issue completion watch.",
      Type.Object({ reason: optionalString, watch_id: requiredText }, objectOptions), actions.cancelIssueCompletionWatch)
  ];
}
