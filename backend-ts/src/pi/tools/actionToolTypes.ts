import type { ActionToolName } from "../runnerTools/runnerActionToolSchemas.ts";

/** Explicit aliases: tool names are not a reversible encoding of action_type. */
export const RUNNER_TOOL_ACTION_TYPES = {
  agent_catalog_list: ["agent.catalog_list"], agent_profile_recommend: ["agent.profile_recommend"],
  executor_profile_assign_proposal: ["agent.executor_assign"], executor_issue_create_proposal: ["agent.workflow_request"],
  review_workflow_request: ["agent.workflow_request"], report_workflow_request: ["agent.workflow_request"],
  needs_user_escalation: ["needs_user.escalate"], human_review_request_create: ["human_review.request"],
  human_review_response: ["human_review.respond"],
  issue_list: ["issue.list"], issue_status_summary: ["issue.status_summary"], issue_execution_status: ["issue.execution_status"],
  issue_acceptance_request: ["issue.acceptance_request"], issue_read: ["issue.read"],
  issue_create_proposal: ["issue.create"], issue_create_batch_proposal: ["issue.create"],
  issue_cancel: ["issue.cancel"], issue_delete: ["issue.delete"], issue_status_update: ["issue.status_update"],
  issue_state_diagnose: ["issue.state_diagnose"], issue_state_repair_proposal: ["issue.state_repair"],
  issue_comment: ["issue.comment"], issue_enqueue_batch_triage: ["issue.enqueue"],
  issue_enqueue_proposal: ["issue.enqueue"], issue_enqueue_next_triage: ["issue.enqueue"],
  schedule_list: ["schedule.list"], schedule_cancel: ["schedule.cancel"],
  issue_completion_watch_create: ["issue_completion_watch.create"], issue_completion_watch_list: ["issue_completion_watch.list"],
  issue_completion_watch_cancel: ["issue_completion_watch.cancel"],
  repo_search: ["repo.search"], repo_read_excerpt: ["repo.read_excerpt"], repo_tree: ["repo.tree"],
  manual_context_intake: [], // Source intake has its own permission envelope, not Pi Action Gate.
  project_status: ["project.status"], project_list: ["project.list"],
  runner_settings_read: ["runner.settings_read"], runner_settings_update: ["runner.settings_update"], system_restart: ["system.restart"],
  session_list: ["session.list"], session_read_summary: ["session.read_summary"], session_steer_proposal: ["session.steer", "session.continue_own"],
  skill_list: ["skill.list"], skill_read: ["skill.read"], skill_recommend: ["skill.recommend"], skill_intent_audit: ["skill.intent_audit"],
  mcp_registry_list: ["mcp.registry.list"], mcp_capability_read: ["mcp.capability.read"], mcp_requirement_recommend: ["mcp.requirement.recommend"],
  mcp_resource_list: ["mcp.resource.list"], mcp_resource_read: ["mcp.resource.read"], mcp_tool_call: ["mcp.tool.call"]
} satisfies Record<ActionToolName, string[]>;

export const MULTI_ACTION_TOOLS = {
  work_control: { parameter: "action", actions: { enqueue: "work.enqueue", retry: "work.retry", cancel: "work.cancel" } },
  run_control: { parameter: "action", actions: { interrupt: "run.interrupt", resume: "run.resume", retry: "run.retry" } },
  schedule_create: { parameter: "what", actions: { remind: "reminder.create", run_issue: "issue.schedule_enqueue", new_issue: "schedule.recurring_create" } },
  skill_manage: { parameter: "operation", actions: { enable: "skill.enable", disable: "skill.disable", update: "skill.update", rollback: "skill.rollback", uninstall: "skill.uninstall" } }
};

export const ACTION_TOOL_TYPES: Readonly<Record<string, readonly string[]>> = {
  ...RUNNER_TOOL_ACTION_TYPES,
  ...Object.fromEntries(Object.entries(MULTI_ACTION_TOOLS).map(([name, tool]) => [name, Object.values(tool.actions)])),
  read: ["sdk.read"], grep: ["sdk.grep"], find: ["sdk.find"], ls: ["sdk.ls"],
  work_list: ["work.list"], work_read: ["work.read"], work_create: ["work.create"], work_update: ["work.update"],
  run_list: ["run.list"], run_read: ["run.read"],
  project_create: ["project.create"], workspace_make_directory: ["workspace.make_directory"], workspace_write_file: ["workspace.write_file"],
  skill_library_list: ["skill.library_list"], skill_inspect_source: ["skill.inspect_source"], skill_template_draft: ["skill.inspect_source"],
  skill_install: ["skill.install"], skill_run: ["skill.run"], skill_verify: ["skill.verify"], skill_use: ["skill.use"],
  soul_propose: ["soul.update"],
  mcp_install_propose: ["mcp.server.install"],
  host_shell: ["host.shell_read", "host.shell_exec"],
  memory_update: ["memory.update"], memory_forget: ["memory.forget"],
  memory_search: ["memory.search"], memory_remember: ["memory.remember"],
  notification_preference_read: ["notification.preference.read"], notification_preference_update: ["notification.preference.update"]
};
