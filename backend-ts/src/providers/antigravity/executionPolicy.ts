import {
  DEFAULT_EXECUTION_POLICY,
  PROVIDER_EXECUTION_POLICY_CAPABILITIES_CONTRACT,
  allPolicyCombinations,
  type ExecutionPolicyRequest,
  type ProviderExecutionPolicyCapabilities,
  type ProviderPolicyAdapter,
  type ProviderPolicyContext
} from "../core/policyContracts.ts";
import { requestEffectSet, resolvedPolicy } from "../core/policyResolution.ts";

/**
 * agy 每次工具调用（strict）或越界调用（其他档位）会发 session/request_permission，由适配器按策略决定。
 * 默认共用用户的 agy 设置；非 strict 时受限策略在执行前被拒绝（见 permissions.agyPolicyEnforceable）。
 */
export const ANTIGRAVITY_EXECUTION_POLICY_CAPABILITIES: ProviderExecutionPolicyCapabilities = {
  contract: PROVIDER_EXECUTION_POLICY_CAPABILITIES_CONTRACT,
  isolation: "tool-policy",
  combinations: allPolicyCombinations("adapter", ["acp"]),
  defaultPolicy: DEFAULT_EXECUTION_POLICY,
  dynamicRestrictions: true,
  proofCapabilities: { nativeMode: "provider-observed", toolDecision: "adapter-enforced" }
};

export const antigravityExecutionPolicyAdapter: ProviderPolicyAdapter = {
  resolvePolicy(request: ExecutionPolicyRequest, context: ProviderPolicyContext) {
    const readOnly = request.access === "read-only";
    const approvalBridge = !readOnly && request.approval !== "unattended";
    return resolvedPolicy(request, {
      effects: requestEffectSet(request),
      isolation: "tool-policy",
      nativeSummary: {
        toolPermission: "agy-settings",
        allowedToolKinds: readOnly ? ["read", "search", "think", "fetch"] : [],
        approvalBridge
      },
      proof: [
        { kind: "provider-native", strength: "provider-observed", ref: `antigravity:${context.providerVersion || "unknown"}` },
        { kind: "adapter-callback", strength: "adapter-enforced", ref: "antigravity:session/request_permission" }
      ],
      warnings: []
    });
  }
};
