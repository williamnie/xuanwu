/** 测试夹具：一个项目范围内的委派授权（原 manager_cycle 的授权面，v0.4.0 M2.6 拆除后仅供测试）。 */
import type { Project } from "../db/repositories/projects.ts";
import { parseMcpPolicy } from "../mcp/policy.ts";
import type { PiGatePolicy } from "../pi/actions/actionGate.ts";
import { parseSkillPolicy } from "../skills/intents.ts";

export function delegatedProjectAuthorization(project: Project): PiGatePolicy {
  const projectID = project.id;
  const authorizedActions = delegatedProjectActions(projectID);
  const skillPolicy = parseSkillPolicy(project.default_skill_policy);
  return {
    allowedActions: [...new Set(authorizedActions.map((action) => action.action_type ?? ""))],
    allowedMcpCapabilities: parseMcpPolicy(project.default_mcp_policy).allowed ?? [],
    ...(skillPolicy.allowed ? { allowedSkillIntents: skillPolicy.allowed } : {}),
    authorizedActions,
    mode: "delegated",
    scope: { project_id: projectID }
  };
}

function delegatedProjectActions(projectID: string): NonNullable<PiGatePolicy["authorizedActions"]> {
  const actions: NonNullable<PiGatePolicy["authorizedActions"]> = [
    { action_type: "agent.profile_recommend", project_id: projectID },
    { action_type: "agent.workflow_request", project_id: projectID },
    { action_type: "human_review.request", project_id: projectID },
    { action_type: "issue.acceptance_request", project_id: projectID },
    { action_type: "issue.list", project_id: projectID }, { action_type: "issue.status_summary", project_id: projectID },
    { action_type: "issue.execution_status", project_id: projectID }, { action_type: "issue.read", project_id: projectID },
    { action_type: "issue.state_diagnose", project_id: projectID }, { action_type: "project.list" },
    { action_type: "project.status", project_id: projectID }, { action_type: "session.list", project_id: projectID },
    { action_type: "session.read_summary", project_id: projectID }, { action_type: "memory.search", project_id: projectID },
    { action_type: "memory.remember", project_id: projectID },
    { action_type: "memory.update", project_id: projectID }, { action_type: "memory.forget", project_id: projectID },
    { action_type: "skill.list" }, { action_type: "skill.read" }, { action_type: "skill.recommend" },
    { action_type: "skill.intent_audit", project_id: projectID },
    { action_type: "sdk.read", project_id: projectID }, { action_type: "sdk.grep", project_id: projectID },
    { action_type: "sdk.find", project_id: projectID }, { action_type: "sdk.ls", project_id: projectID },
    { action_type: "mcp.registry.list", project_id: projectID }, { action_type: "mcp.capability.read", project_id: projectID },
    { action_type: "mcp.requirement.recommend", project_id: projectID },
    { action_type: "mcp.resource.list", project_id: projectID }, { action_type: "mcp.resource.read", project_id: projectID },
    { action_type: "mcp.tool.call", project_id: projectID },
    { action_type: "work.enqueue", project_id: projectID }
  ];
  return actions;
}
