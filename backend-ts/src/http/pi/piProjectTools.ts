import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { createMatterTools } from "../../pi/matters/matterTools.ts";
import { createOwnerMatterTools } from "../../pi/matters/ownerMatterTools.ts";
import { createSkillOwnerRunTools } from "../../skills/business/skillOwnerRun.ts";
import { createPiBrainReadTools, PI_BRAIN_READ_TOOL_NAMES } from "../../pi/brain/brainReadTools.ts";
import { createPiDispatchPlanTools, PI_BRAIN_WRITE_TOOL_NAMES } from "../../pi/brain/dispatchPlanTool.ts";
import { createPiCardDecideTools, PI_CARD_DECIDE_TOOL_NAMES } from "../../pi/brain/cardDecideTool.ts";
import { createSkillCandidateTools, PI_SKILL_CANDIDATE_TOOL_NAMES } from "../../pi/brain/skillCandidateTool.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import type { Project } from "../../db/repositories/projects.ts";
import { createStandingTools } from "../../pi/precedents/standingTool.ts";
import { createSoulProposalTools } from "../../pi/tools/soulProposalTool.ts";
import { createHostShellTools, HOST_SHELL_TOOL_NAMES } from "../../pi/tools/hostShellTool.ts";
import { createPlaybookTools, PI_PLAYBOOK_TOOL_NAMES } from "../../pi/tools/playbookTool.ts";
import { createSkillLibraryTools } from "../../pi/tools/skillLibraryTools.ts";
import { SKILL_LIBRARY_TOOL_NAMES } from "../../pi/tools/skillLibraryContracts.ts";
import { createPiMemoryTools, PI_MEMORY_TOOL_NAMES } from "../../pi/memory/memoryTools.ts";
import {
  createPiNotificationPreferenceTools,
  PI_NOTIFICATION_PREFERENCE_TOOL_NAMES
} from "../../pi/notifications/notificationPreferenceTools.ts";
import { createPiContactTools, PI_CONTACT_TOOL_NAMES } from "../../pi/contact/notifyUserTool.ts";
import { createPiRunnerActions, type PiRunnerActionContext } from "../../pi/runnerTools/runnerActions.ts";
import { PI_MCP_TOOL_NAMES } from "../../pi/mcp/mcpToolDefinitions.ts";
import { createMcpInstallTools, MCP_INSTALL_TOOL_NAMES } from "../../pi/mcp/mcpInstallProposal.ts";
import { createPiRunnerActionTools, PI_RUNNER_ACTION_TOOL_NAMES } from "../../pi/runnerTools/runnerActionTools.ts";
import {
  createPiSupervisorControlTools,
  SUPERVISOR_CONTROL_TOOL_NAMES
} from "../../pi/supervisor/supervisorControlTools.ts";
import {
  createPiLocalWorkspaceTools,
  PI_LOCAL_WORKSPACE_TOOL_NAMES
} from "../../pi/tools/localWorkspaceTools.ts";

export const PI_READ_ONLY_TOOLS = ["read", "grep", "find", "ls"] as const;
export const PI_ALLOWED_TOOLS = [
  ...PI_READ_ONLY_TOOLS,
  ...SKILL_LIBRARY_TOOL_NAMES,
  ...PI_RUNNER_ACTION_TOOL_NAMES,
  ...SUPERVISOR_CONTROL_TOOL_NAMES,
  ...PI_LOCAL_WORKSPACE_TOOL_NAMES,
  ...PI_MEMORY_TOOL_NAMES,
  ...PI_NOTIFICATION_PREFERENCE_TOOL_NAMES,
  ...PI_CONTACT_TOOL_NAMES,
  ...PI_BRAIN_READ_TOOL_NAMES,
  ...PI_BRAIN_WRITE_TOOL_NAMES,
  ...PI_CARD_DECIDE_TOOL_NAMES,
  ...PI_SKILL_CANDIDATE_TOOL_NAMES,
  ...PI_MCP_TOOL_NAMES,
  "soul_propose",
  "standing_instruction",
  ...MCP_INSTALL_TOOL_NAMES,
  ...HOST_SHELL_TOOL_NAMES,
  ...PI_PLAYBOOK_TOOL_NAMES
] as const;

export function createPiProjectTools(
  db: RunnerDatabase,
  project?: Project,
  context: Omit<PiRunnerActionContext, "project"> = {}
): ToolDefinition[] {
  return [
    ...createSkillLibraryTools(db, project, context),
    ...createPiRunnerActionTools(createPiRunnerActions(db, { ...context, project })),
    ...createPiLocalWorkspaceTools(db, project, context),
    ...createHostShellTools(db, context),
    ...createPlaybookTools(),
    ...createSoulProposalTools(db, context),
    ...createStandingTools(db, context),
    ...createMcpInstallTools(db, context),
    ...createPiSupervisorControlTools(db, project, context),
    ...createPiMemoryTools(db, {
      authorization: context.authorization,
      bus: context.bus,
      conversationID: context.conversationID,
      delegationID: context.delegationID,
      heartbeatID: context.heartbeatID,
      projectID: project?.id,
      source: context.source
    }),
    ...createPiNotificationPreferenceTools(db, {
      authorization: context.authorization,
      bus: context.bus,
      conversationID: context.conversationID,
      delegationID: context.delegationID,
      heartbeatID: context.heartbeatID,
      projectID: project?.id,
      source: context.source
    }),
    ...createPiBrainReadTools(db, { source: context.source }),
    ...createPiDispatchPlanTools(db, {
      source: context.source, sourceTurn: context.sourceTurn, conversationID: context.conversationID, onIssueEnqueued: context.onIssueEnqueued
    }),
    ...createPiCardDecideTools(db, {
      source: context.source,
      bus: context.bus,
      continuations: context.continuations,
      config: context.config,
      providers: context.providers
    }),
    ...createSkillCandidateTools(db, { source: context.source, conversationID: context.conversationID }),
    ...createMatterTools(db, { conversationID: context.conversationID, source: context.source, onIssueEnqueued: context.onIssueEnqueued }),
    ...createOwnerMatterTools(db, { bus: context.bus, conversationID: context.conversationID, source: context.source, sourceTurn: context.sourceTurn }),
    ...createSkillOwnerRunTools(db, context),
    ...createPiContactTools(db, {
      conversationID: context.conversationID,
      delegationID: context.delegationID,
      heartbeatID: context.heartbeatID,
      issueID: context.issueID,
      projectID: project?.id,
      source: context.source
    })
  ];
}
