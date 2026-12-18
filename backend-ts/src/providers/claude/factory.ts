import type { ProviderRuntimeConfig } from "../../config/env.ts";
import { asProviderId, type ExecutorProvider, type ProviderEvent } from "../types.ts";
import type { ExecutorProviderManifest, ProviderCapabilities } from "../core/manifest.ts";
import type { ProviderFactory, ProviderRuntimeConfig as RegistryProviderConfig, RegisteredProvider } from "../core/registry.ts";
import { detectProviderCommand } from "../core/command.ts";
import { ClaudeHerdrProvider } from "./herdrProvider.ts";
import { inspectHerdr } from "./herdrTransport.ts";
import { createClaudeExecutorProvider } from "./provider.ts";
import { CLAUDE_EXECUTION_POLICY_CAPABILITIES, claudeExecutionPolicyAdapter } from "./executionPolicy.ts";
import { bt } from "../../i18n/text.ts";

/**
 * P8：Claude ProviderFactory——SDK 与 CLI transport 共享 manifest/session projection。
 * - capability 只声明实际实现（不声明未验证的 live steer/model_list）；
 * - SDK 与 herdr 都有真实账号跑通记录，supportLevel 为 tested（docs/agent-provider-matrix.md）；
 * - Claude-native history parser（sessionHistory.ts）留在 Claude module；
 * - 本地 CLI 登录、设置和 Session 复用由 delegate（cliProvider）保持。
 */

const CLAUDE_CAPABILITIES: ProviderCapabilities = {
  issueExecution: true,
  sessions: { create: true, list: true, read: true, resume: true, fork: false, steerWhileRunning: false, export: false },
  control: { interrupt: true, approvals: "host-callback" },
  models: { list: false, switchDuringSession: false },
  usage: { tokens: "attempt", money: "provider-reported" }
};

export function claudeManifest(): ExecutorProviderManifest {
  return {
    id: asProviderId("claude"),
    displayName: "Claude Agent SDK",
    supportLevel: "tested",
    transports: ["sdk", "stdio-json", "herdr"],
    capabilities: CLAUDE_CAPABILITIES,
    executionPolicy: CLAUDE_EXECUTION_POLICY_CAPABILITIES,
    processObservability: "lease",
    executionSettings: {
      settings: [
        { kind: "string", key: "model", label: "Model" },
        { kind: "enum", key: "mode", label: "Transport", options: [
          { value: "sdk", label: "SDK" },
          { value: "cli-fallback", label: "CLI fallback" },
          { value: "herdr", label: bt("b.providers.claude.factory.1") }
        ] },
        { kind: "enum", key: "auth_mode", label: "Auth source", options: [
          { value: "local-cli", label: bt("b.providers.claude.factory.2") },
          { value: "runner-env", label: "Runner env" }
        ] }
      ]
    },
    sessionPresentation: { viewContract: "xw.provider-session.v1" }
  };
}

type ClaudeFactoryOptions = {
  eventSink?: (event: ProviderEvent) => void;
  /** herdr 终端台账目录；中心与节点各用自己的 stateDir，使服务重启后接回原生终端。 */
  stateDir?: string;
};

export function claudeFactory(options: ClaudeFactoryOptions = {}): ProviderFactory {
  const manifest = claudeManifest();
  return {
    manifest,
    parseConfig: (raw: unknown) => (raw ?? {}) as RegistryProviderConfig,
    autoDetect: (config) => {
      if (config.mode === "herdr") {
        const probe = inspectHerdr(config as ProviderRuntimeConfig);
        return { installed: true, ready: probe.ready, reason: probe.reason };
      }
      if (config.mode !== "cli-fallback") return { installed: true, ready: true };
      const detected = detectProviderCommand(config.command);
      return { ...detected, ready: detected.installed };
    },
    create: (config: RegistryProviderConfig) => {
      const instance: ExecutorProvider = config.mode === "herdr"
        ? new ClaudeHerdrProvider(config as ProviderRuntimeConfig, { eventSink: options.eventSink, stateDir: options.stateDir })
        : createClaudeExecutorProvider(config as ProviderRuntimeConfig, options.eventSink);
      return Object.assign(instance, { manifest, policyAdapter: claudeExecutionPolicyAdapter }) as RegisteredProvider;
    }
  };
}
