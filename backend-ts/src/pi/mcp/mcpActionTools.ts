import type { RunnerDatabase } from "../../db/database.ts";
import { isMcpServerAuthorized, type McpCapability, listMcpResources, publicMcpRegistry, readMcpCapability, readMcpServer, recommendMcpRequirements } from "../../mcp/registry.ts";
import { executeSafePiAction, type PiActionContext, type PiActionRequest } from "../actions/actionEngine.ts";
import { readMcpResourceWithAdapter } from "./mcpResourceRead.ts";
import { callMcpTool } from "./mcpToolCall.ts";
import { mcpToolProviderID } from "./mcpToolProvider.ts";
import { resolveMcpInvocationApproval } from "../../mcp/approvalPolicy.ts";
import { cleanString } from "../../util/values.ts";

export type PiMcpActionLayer = {
  callMcpTool(input: McpToolCallInput): unknown;
  listMcpRegistry(input: McpRegistryListInput): unknown;
  listMcpResources(input: McpResourceListInput): unknown;
  readMcpCapability(input: McpCapabilityReadInput): unknown;
  readMcpResource(input: McpResourceReadInput): unknown;
  recommendMcpRequirements(input: McpRequirementRecommendInput): unknown;
};

type McpActionContext = PiActionContext & { projectID?: string };
type McpRegistryListInput = {};
type McpCapabilityReadInput = { capability_id: string };
type McpRequirementRecommendInput = { description?: string; project_id?: string; title?: string };
type McpResourceListInput = { server_id?: string };
type McpResourceReadInput = { capability_id: string };
type McpToolCallInput = { capability_id: string; input?: Record<string, unknown>; timeout_ms?: number };

export function createPiMcpActions(db: RunnerDatabase, context: McpActionContext = {}): PiMcpActionLayer {
  const mcpContext = { ...context, source: context.source || "pi_mcp_tool" };
  return {
    callMcpTool: (input) => safeMcpToolCall(db, mcpContext, input),
    listMcpRegistry: () => safeMcpRegistry(db, mcpContext),
    listMcpResources: (input) => safeMcpResources(db, mcpContext, input),
    readMcpCapability: (input) => safeMcpCapability(db, mcpContext, input),
    readMcpResource: (input) => safeMcpResource(db, mcpContext, input),
    recommendMcpRequirements: (input) => safeMcpRecommend(db, mcpContext, input)
  };
}

function safeMcpToolCall(db: RunnerDatabase, context: McpActionContext, input: McpToolCallInput) {
  const capabilityID = cleanString(input.capability_id);
  const capability = readMcpCapability(capabilityID, { database: db });
  const server = capability ? readMcpServer(capability.server_id, { database: db }) : null;
  const approval = capability && server ? resolveMcpInvocationApproval({
    capability,
    db,
    projectID: cleanString(context.projectID),
    server
  }) : null;
  const request: PiActionRequest = {
    actionType: "mcp.tool.call",
    payload: cleanPayload({
      capability_id: capabilityID,
      input: input.input ?? {},
      provider_id: server ? mcpToolProviderID(server.id) : "",
      approval_mode: approval?.approvalMode ?? "dangerous_only",
      capability_fingerprint: approval?.capabilityFingerprint ?? "",
      approval_grant_id: approval?.grantID ?? "",
      tool_name: capability?.name ?? "",
      // 待批时卡片上的「以后都允许 …」按钮文案（App / 网页共用 host_shell 的字段）。后台回合（manual）每次都要问，不给点了没用的按钮。
      always_allow_program: context.authorization?.mode !== "manual" && approval?.requiresConfirmation && capability && server ? `${server.name || server.id} / ${capability.name}` : "",
      timeout_ms: input.timeout_ms
    }),
    projectID: cleanString(context.projectID),
    preconditionFailure: approval?.preconditionFailure || (
      !capability || !server || !isMcpServerAuthorized(server)
        ? "MCP capability is not installed and enabled"
        : ""
    ),
    riskOverride: capability && approval ? {
      requiresConfirmation: approval.requiresConfirmation,
      riskLevel: approval.riskLevel
    } : { requiresConfirmation: true, riskLevel: "high" }
  };
  return executeSafePiAction(db, context, {
    ...request,
    execute: () => callMcpTool({
      authorization: context.authorization,
      auditContext: auditContext(context),
      capabilityID,
      db,
      input: input.input ?? {},
      registry: { database: db },
      timeoutMs: input.timeout_ms
    })
  });
}

function safeMcpRegistry(db: RunnerDatabase, context: McpActionContext) {
  return executeSafePiAction(db, context, {
    actionType: "mcp.registry.list",
    payload: {},
    projectID: cleanString(context.projectID),
    execute: () => ({ items: publicMcpRegistry({ database: db }) })
  });
}

function safeMcpCapability(db: RunnerDatabase, context: McpActionContext, input: McpCapabilityReadInput) {
  const capabilityID = cleanString(input.capability_id);
  return executeSafePiAction(db, context, {
    actionType: "mcp.capability.read",
    payload: { capability_id: capabilityID },
    projectID: cleanString(context.projectID),
    execute: () => publicMcpCapability(readMcpCapability(capabilityID, { database: db })) ?? { id: capabilityID, missing: true }
  });
}

function safeMcpRecommend(db: RunnerDatabase, context: McpActionContext, input: McpRequirementRecommendInput) {
  const projectID = cleanString(input.project_id) || cleanString(context.projectID);
  return executeSafePiAction(db, context, {
    actionType: "mcp.requirement.recommend",
    payload: cleanPayload({ project_id: projectID, title: input.title ?? "", description: input.description ?? "" }),
    projectID,
    execute: () => ({ items: recommendMcpRequirements(input, { database: db }) })
  });
}

function safeMcpResources(db: RunnerDatabase, context: McpActionContext, input: McpResourceListInput) {
  const serverID = cleanString(input.server_id);
  const server = serverID === "" ? null : readMcpServer(serverID, { database: db });
  const request = {
    actionType: "mcp.resource.list",
    payload: cleanPayload({ server_id: serverID }),
    projectID: cleanString(context.projectID)
  };
  if (serverID !== "" && (!server || !isMcpServerAuthorized(server))) {
    return denyMcpAction(db, context, request);
  }
  return executeSafePiAction(db, context, {
    ...request,
    execute: () => ({ items: listMcpResources(serverID, { database: db }) })
  });
}

function safeMcpResource(db: RunnerDatabase, context: McpActionContext, input: McpResourceReadInput) {
  const capabilityID = cleanString(input.capability_id);
  const capability = readMcpCapability(capabilityID, { database: db });
  const server = capability ? readMcpServer(capability.server_id, { database: db }) : null;
  const request: PiActionRequest = {
    actionType: "mcp.resource.read",
    payload: { capability_id: capabilityID },
    projectID: cleanString(context.projectID),
    riskOverride: capability ? {
      requiresConfirmation: capability.requires_confirmation,
      riskLevel: capability.risk_level
    } : { requiresConfirmation: true, riskLevel: "high" }
  };
  if (!capability || !server || !isMcpServerAuthorized(server)) return denyMcpAction(db, context, request);
  if (capability.permission !== "read") return denyMcpAction(db, context, request);
  return executeSafePiAction(db, context, {
    ...request,
    execute: () => readMcpResourceWithAdapter({
      auditContext: auditContext(context),
      capabilityID,
      db,
      registry: { database: db }
    })
  });
}

function denyMcpAction(db: RunnerDatabase, context: McpActionContext, request: PiActionRequest) {
  const forbidden = [request.actionType];
  return executeSafePiAction(db, {
    ...context,
    authorization: { ...context.authorization, forbiddenActions: forbidden, forbidden_actions: forbidden }
  }, {
    ...request,
    execute: () => ({ denied: true })
  });
}

function cleanPayload(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => (
    keepPayloadValue(value)
  )));
}

function keepPayloadValue(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return cleanString(value) !== "";
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
}

function auditContext(context: McpActionContext) {
  return {
    conversationID: cleanString(context.conversationID),
    delegationID: cleanString(context.delegationID),
    heartbeatID: cleanString(context.heartbeatID),
    projectID: cleanString(context.projectID),
    source: cleanString(context.source) || "pi_mcp_tool"
  };
}

function publicMcpCapability(capability: McpCapability | null): McpCapability | null {
  if (!capability) return null;
  return capability;
}
