import { asProviderId, type ExecutorProvider } from "../types.ts";
import type { ProviderRuntimeConfig } from "../../config/env.ts";
import type { ExecutorProviderManifest, ProviderCapabilities } from "../core/manifest.ts";
import type { ProviderFactory, RegisteredProvider } from "../core/registry.ts";
import { AntigravityExecutorProvider, type AntigravityExecutorProviderOptions } from "./provider.ts";
import { probeAntigravityRuntime } from "./runtime.ts";
import { ANTIGRAVITY_EXECUTION_POLICY_CAPABILITIES, antigravityExecutionPolicyAdapter } from "./executionPolicy.ts";
import { bt } from "../../i18n/text.ts";

/**
 * Antigravity CLI（agy）ProviderFactory：经 `agy acp`（Agent Client Protocol，JSON-RPC stdio）接入。
 * 会话 list/load/resume 与权限回调均由 ACP 原生提供；capability 只声明已实现的部分。
 */
const ANTIGRAVITY_CAPABILITIES: ProviderCapabilities = {
  issueExecution: true,
  sessions: { create: true, resume: true, list: true, read: true, fork: false, steerWhileRunning: false, export: false },
  control: { interrupt: true, approvals: "host-callback" },
  models: { list: true, switchDuringSession: true },
  usage: { tokens: "attempt" }
};

export function antigravityManifest(): ExecutorProviderManifest {
  return {
    id: asProviderId("antigravity"),
    displayName: "Antigravity",
    supportLevel: "preview",
    transports: ["acp"],
    capabilities: ANTIGRAVITY_CAPABILITIES,
    executionPolicy: ANTIGRAVITY_EXECUTION_POLICY_CAPABILITIES,
    processObservability: "lease",
    sessionPresentation: { viewContract: "xw.provider-session.v1" },
    executionSettings: {
      settings: [
        { kind: "string", key: "model", label: "Model" },
        { kind: "enum", key: "thinking", label: "Thinking level", options: [
          { value: "low", label: bt("b.providers.antigravity.factory.1") },
          { value: "medium", label: bt("b.providers.antigravity.factory.2") },
          { value: "high", label: bt("b.providers.antigravity.factory.3") },
          { value: "xhigh", label: bt("b.providers.antigravity.factory.4") }
        ] },
        { kind: "string", key: "command", label: "agy CLI executable" },
        { kind: "string", key: "configDir", label: "App data directory" }
      ]
    }
  };
}

export function antigravityFactory(options: AntigravityExecutorProviderOptions = {}): ProviderFactory {
  const manifest = antigravityManifest();
  return {
    manifest,
    parseConfig: (raw: unknown) => (raw ?? {}) as Record<string, unknown>,
    autoDetect: (config) => {
      const probe = probeAntigravityRuntime(config as ProviderRuntimeConfig);
      return { installed: probe.installed, ready: probe.ready, ...(probe.reason ? { reason: probe.reason } : {}), runtimeStatus: probe.status };
    },
    create: (config) => {
      const instance = new AntigravityExecutorProvider(config as ProviderRuntimeConfig, options) as ExecutorProvider;
      return Object.assign(instance, { manifest, policyAdapter: antigravityExecutionPolicyAdapter }) as RegisteredProvider;
    }
  };
}
