import type { RunnerConfig } from "../config/env.ts";
import type { AgenticWorkerClient } from "../agentic/protocol.ts";
import type { RunnerDatabase } from "../db/database.ts";
import type { EventBus } from "../events/bus.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../providers/types.ts";
import type { ProviderRegistry } from "../providers/core/registry.ts";
import type { PiOpenAICodexModelDiscovery, PiOpenAICodexOAuthLogin } from "./pi/piOAuthApi.ts";
import type { PiOAuthRuntimeFactory } from "./pi/piOAuthApi.model.ts";
import type { SystemRestartAuditEvent } from "./system/systemRestartApi.ts";
import type { NodeHub } from "../nodes/hub.ts";

export type ReadApiContext = {
  agenticClient?: AgenticWorkerClient;
  auditSystemRestart?: (event: SystemRestartAuditEvent) => void;
  bus?: EventBus;
  codexSessionsDir?: string;
  config?: RunnerConfig;
  database: RunnerDatabase;
  readDatabase?: RunnerDatabase;
  interruptTimeoutMs?: number;
  nodeHub?: NodeHub;
  piOpenAICodexModelDiscovery?: PiOpenAICodexModelDiscovery;
  piOpenAICodexOAuthLogin?: PiOpenAICodexOAuthLogin;
  piOAuthLoginTimeoutMs?: number;
  piOAuthRuntime?: PiOAuthRuntimeFactory;
  localPiAgentDir?: string;
  /** 本机技能导入扫描的用户目录（默认 os.homedir()），测试注入。 */
  localSkillHomeDir?: string;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
  providersRegistry?: ProviderRegistry;
  restartDelayMs?: number;
  restartProcess?: () => void;
  supervisorManaged?: boolean;
  webhookSigningSecret?: string;
};
