import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { PiActionContext } from "../actions/actionEngine.ts";
import { classifyPiActionRisk } from "../actions/actionGate.ts";
import { actionList, allowedActionType, delegatedActionCovered, forbiddenByPolicy, trustedReadOnlyAction } from "../actions/actionAuthorization.ts";
import { isRunnerChatSource } from "../runnerTools/runnerChatAuthorization.ts";
import { ACTION_TOOL_TYPES, MULTI_ACTION_TOOLS } from "./actionToolTypes.ts";

export function runtimeToolAuthorization(context: PiActionContext, extraTypes: ReadonlyMap<string, readonly string[]> = new Map()) {
  const policy = context.authorization;
  // 用户对话的目标授权在调用时按点名的 Issue/会话动态补上，这里只剔除白名单之外、调用必被拒的工具。
  const chat = isRunnerChatSource(context.source) && policy !== undefined;
  const filter = chat || policy?.mode === "delegated" || policy?.mode === "autonomous";
  const allowed = (actionType: string) => {
    const risk = classifyPiActionRisk(actionType);
    const envelope = { action_type: actionType, payload: {}, source: context.source || "pi_runtime",
      risk_level: risk.riskLevel, requires_confirmation: risk.requiresConfirmation };
    // Use the very same allowlist and trusted-read exception as the execution gate.
    if (forbiddenByPolicy(envelope, policy!) || !allowedActionType(envelope, policy!, risk.gate)) return false;
    if (chat) return true;
    if (actionList(policy!.allowed_actions ?? policy!.allowedActions).length > 0 || !policy!.authorizedActions?.length) return true;
    if (trustedReadOnlyAction(envelope, risk.gate) && policy!.enforceAuthorizedReadScope !== true) return true;
    if (policy!.askOnMissingAuthorization === true || policy!.ask_on_missing_authorization === true) return true;
    // Target/payload constraints still belong to the gate at invocation time.
    return delegatedActionCovered(envelope, { ...policy, authorizedActions: policy!.authorizedActions.map(({ action_type }) => ({ action_type })) });
  };
  const types = (name: string) => extraTypes.get(name) ?? ACTION_TOOL_TYPES[name] ?? [];
  const permits = (name: string) => !filter || types(name).length === 0 || types(name).some(allowed);
  return {
    permits,
    definitions(tools: ToolDefinition[]): ToolDefinition[] {
      return tools.filter(tool => permits(tool.name)).map(tool => {
        const multi = MULTI_ACTION_TOOLS[tool.name as keyof typeof MULTI_ACTION_TOOLS];
        if (!filter || !multi) return tool;
        const operations = Object.entries(multi.actions).filter(([, type]) => allowed(type)).map(([operation]) => operation);
        if (operations.length === Object.keys(multi.actions).length) return tool;
        const parameters = tool.parameters as { properties: Record<string, unknown> };
        return { ...tool, parameters: { ...parameters, properties: {
          ...parameters.properties, [multi.parameter]: operations.length === 1
            ? Type.Literal(operations[0]!) : Type.Union(operations.map(operation => Type.Literal(operation)))
        } } } as ToolDefinition;
      });
    }
  };
}
