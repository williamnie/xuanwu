import type { ProviderRuntimeConfig } from "../../config/env.ts";
import { asProviderId, type ExecutorProvider } from "../types.ts";
import type { ExecutorProviderManifest, ProviderCapabilities } from "../core/manifest.ts";
import type { ProviderFactory, ProviderRuntimeConfig as RegistryProviderConfig, RegisteredProvider } from "../core/registry.ts";
import { detectProviderCommand } from "../core/command.ts";
import { createCodexExecutorProvider, type CodexAppEventSink } from "./provider.ts";
import { CODEX_EXECUTION_POLICY_CAPABILITIES, codexExecutionPolicyAdapter } from "./executionPolicy.ts";
import type { CodexThreadTitleGenerator } from "./threadNaming.ts";
import { bt } from "../../i18n/text.ts";

/**
 * P7：Codex ProviderFactory——app-server 生命周期迁入 registry facet。
 * thread/turn 映射为 session/message refs（legacyProjection 单一来源）；
 * approvals/model list/interrupt/session 全能力 manifest；
 * native "Open in Codex App" action 经 manifest sessionPresentation 提供。
 * Codex index reconciliation 与 rollout recovery 留在 Codex module（不在本 factory）。
 */

const CODEX_CAPABILITIES: ProviderCapabilities = {
  issueExecution: true,
  sessions: { create: true, list: true, read: true, resume: true, fork: false, steerWhileRunning: false, export: true },
  control: { interrupt: true, approvals: "host-callback" },
  models: { list: true, switchDuringSession: false },
  usage: { tokens: "attempt", money: "provider-reported" }
};

export function codexManifest(): ExecutorProviderManifest {
  return {
    id: asProviderId("codex"),
    displayName: "Codex",
    supportLevel: "tested",
    transports: ["rpc", "stdio-json"],
    capabilities: CODEX_CAPABILITIES,
    executionPolicy: CODEX_EXECUTION_POLICY_CAPABILITIES,
    processObservability: "lease",
    executionSettings: {
      settings: [
        { kind: "string", key: "model", label: "Model" },
        { kind: "enum", key: "reasoning_effort", label: "Reasoning effort", options: [
          { value: "", label: bt("b.providers.codex.factory.1") },
          { value: "minimal", label: "Minimal" },
          { value: "low", label: bt("b.providers.codex.factory.2") },
          { value: "medium", label: bt("b.providers.codex.factory.3") },
          { value: "high", label: bt("b.providers.codex.factory.4") },
          { value: "xhigh", label: bt("b.providers.codex.factory.5") }
        ] },
        { kind: "enum", key: "service_tier", label: "Service tier", options: [
          { value: "", label: bt("b.providers.codex.factory.6") },
          { value: "priority", label: "Priority" }
        ] }
      ]
    },
    sessionPresentation: {
      emptySession: false,
      viewContract: "xw.provider-session.v1",
      nativeActions: [{ id: "open-in-codex-app", label: "Open in Codex App", kind: "open-in-app" }]
    }
  };
}

type CodexFactoryOptions = {
  appEventSink?: CodexAppEventSink;
  ownershipFile?: string;
  generateTitle?: CodexThreadTitleGenerator;
  developerInstructions?: string;
};

export function codexFactory(options: CodexFactoryOptions = {}): ProviderFactory {
  const manifest = codexManifest();
  return {
    manifest,
    // env.ts 已把 providers.codex 解析为 ProviderRuntimeConfig；直接透传
    parseConfig: (raw: unknown) => (raw ?? {}) as RegistryProviderConfig,
    autoDetect: (config) => {
      const detected = detectProviderCommand(config.command);
      return { ...detected, ready: detected.installed };
    },
    create: (config: RegistryProviderConfig) => {
      const instance = createCodexExecutorProvider(config as ProviderRuntimeConfig, options.appEventSink, {
        ownershipFile: options.ownershipFile,
        generateTitle: options.generateTitle,
        developerInstructions: options.developerInstructions
      }) as ExecutorProvider;
      return Object.assign(instance, { manifest, policyAdapter: codexExecutionPolicyAdapter }) as RegisteredProvider;
    }
  };
}
