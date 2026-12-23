import type { SessionContinuationSender } from "../../app/sessionContinuations.ts";
import type { AppLanguage } from "../../i18n/language.ts";
import type { PiChatToolMode, PiRuntimePromptProfile } from "../../pi/runtime/runtimePromptProfile.ts";
import type { SystemRestartAuditEvent } from "../system/systemRestartApi.ts";
import type { ProviderCatalogEntry } from "../../providers/core/catalog.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../../providers/types.ts";
import type { SupervisorContextResolution } from "../../pi/supervisor/supervisorContextResolver.ts";
import type { EventBus } from "../../events/bus.ts";
import { type PiGatePolicy, PI_SAFE_ACTION_TYPES } from "../../pi/actions/actionGate.ts";
import type { Project } from "../../db/repositories/projects.ts";
import type { PiAgent } from "../../db/repositories/pi.ts";
import type { RunnerConfig } from "../../config/env.ts";
import { type Model, getModel, getProviders, type KnownProvider } from "@earendil-works/pi-ai/compat";
import { SUPERVISOR_CONTROL_MUTATION_ACTION_TYPES } from "../../pi/supervisor/supervisorControlContracts.ts";
import { type SmokeRuntime, loadSmokeRuntime, resolveDefaultRepoRoot } from "../../spikes/piSmokeSupport.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { dirname, join, resolve } from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { piCredentialPaths, createPiModelRuntime, selectedCredentialSource } from "../../pi/runtime/piModelRuntime.ts";
import { isAlreadyExists as isFileExistsError } from "../auth.ts";
import { errorMessage } from "../../util/values.ts";
import { buildPiRuntimeContextEnvelope, recordPiRuntimeContextEnvelopeAudit } from "../../pi/runtime/runtimeContextEnvelope.ts";
import { installPiProviderSecretOverride } from "../../security/secrets/piProviderRuntime.ts";
import { createPiRuntimeToolKit, recordPiRuntimeToolRegistryAudit, unavailablePiRuntimeToolRegistryAudit } from "../../pi/tools/piRuntimeTools.ts";
import { buildPiRuntimeSystemPrompt } from "./piRuntimePrompt.ts";
import { createPiRuntimeResourceLoader } from "./piRuntimeResources.ts";
import { installPiContextBudgetObservation } from "./piContextBudgetObservation.ts";
import { installPiSdkToolAudit } from "./piSdkToolAudit.ts";
import { installStableCacheKey, runtimeAgentFor, runtimeCacheKey } from "../../pi/runtime/costRouting.ts";
import { mkdir, writeFile } from "node:fs/promises";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

export type PiRuntimeResult = { piSessionId: string; sessionFile: string };

export type PiRuntimeSession = Awaited<ReturnType<typeof createPiRuntimeSession>>;

export type RuntimeSessionInput = {
  agent: PiAgent;
  auditSystemRestart?: (event: SystemRestartAuditEvent) => void;
  authorization?: PiGatePolicy;
  bus?: EventBus;
  continuations?: SessionContinuationSender;
  channelContext?: string;
  chatToolMode?: PiChatToolMode;
  codeAgentCatalog?: readonly ProviderCatalogEntry[];
  cliConnectorDirs?: string[];
  conversationID: string;
  config?: RunnerConfig;
  delegationID?: string;
  env?: Record<string, string | undefined>;
  heartbeatID?: string;
  issueID?: number;
  notificationTarget?: {
    connectorID: string;
    conversationID: string;
    replyToMessageID?: string;
    threadID?: string;
  };
  outputLanguage?: AppLanguage;
  onIssueEnqueued?: (projectID: string) => void;
  project?: Project;
  promptProfile: PiRuntimePromptProfile;
  /** 没有主人原话的后台回合（pi/brain/brainTurn.ts）拿什么去检索记忆。 */
  memoryQuery?: string;
  memoryReflection?: import("../../pi/memory/memoryReflectionQueue.ts").ReflectionLease;
  issueRunID?: string;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
  /** 除常驻工具外必须直接可用的工具（事项会话的 Matter 工具）。 */
  requiredTools?: readonly string[];
  restartDelayMs?: number;
  restartProcess?: () => void;
  retry?: {
    baseDelayMs?: number;
    enabled?: boolean;
    maxRetries?: number;
    provider?: { maxRetries?: number; maxRetryDelayMs?: number; timeoutMs?: number };
  };
  sessionFile?: string;
  source?: string;
  sourceTurn?: { id?: string; source?: string; userPrompt?: string };
  supervisorContext?: SupervisorContextResolution;
  supervisorManaged?: boolean;
  toolProject?: Project;
};

export type RuntimeCleanup = () => void;

export type PiModelRegistry = { find(provider: string, modelID: string): Model<any> | undefined };

export const PI_RUNNER_CHAT_ACTIONS = [
  "skill.install", "skill.enable", "skill.disable", "skill.update", "skill.rollback", "skill.uninstall",
  ...PI_SAFE_ACTION_TYPES,
  "agent.executor_assign",
  "agent.workflow_request",
  "human_review.respond",
  "issue.create",
  "issue.cancel",
  "issue.delete",
  "issue.acceptance_request",
  "issue.enqueue",
  "issue.schedule_enqueue",
  "schedule.recurring_create",
  "schedule.cancel",
  "reminder.create",
  "issue.status_update",
  "issue.state_repair",
  "session.steer", "session.continue_own",
  "issue_completion_watch.create",
  "issue_completion_watch.cancel",
  "notification.preference.update",
  "project.create",
  "runner.settings_update",
  "system.restart",
  "workspace.make_directory",
  "workspace.write_file",
  "host.shell_exec",
  "soul.update",
  // 已安装并启用的 MCP 工具；风险由 MCP 审批策略决定（只读/普通写直接执行，高风险每次确认或按「以后都允许」）。
  "mcp.tool.call",
  "mcp.server.install",
  ...SUPERVISOR_CONTROL_MUTATION_ACTION_TYPES
] as const;

export const PI_RUNTIME_ROOT = "pi-runtime";

export const RUNNER_RUNTIME_ROOT = ".runner";

export const RUNNER_SESSIONS_DIR = "sessions";

export const RUNNER_AGENT_DIR = "runner";

export const PI_SMOKE_FAUX_PROVIDER = "pi-smoke-faux";

export const PI_SMOKE_FAUX_API = "pi-smoke-faux-api";

export const PI_SMOKE_FAUX_MODEL = "faux-1";

export const PI_SMOKE_FAUX_RESPONSE = "pi-smoke-response-ok";

export function defaultIssueQueryScope(input: RuntimeSessionInput): "global" | "project" {
  if (input.promptProfile !== "chat" || input.chatToolMode === "review") return "project";
  const binding = input.supervisorContext?.provenance.target_binding;
  return binding === "explicit" || binding === "one_shot" ? "project" : "global";
}

/** 压缩触发的上下文上限（token）。固定提示词和工具约 3 万，留约 5 万给对话历史。 */
export const COMPACTION_TRIGGER_MAX_TOKENS = 80_000;

export function piRuntimeCompactionSettings(model: { contextWindow: number } | undefined): {
  enabled: true;
  keepRecentTokens: number;
  reserveTokens: number;
} {
  const contextWindow = positiveContextWindow(model?.contextWindow);
  if (contextWindow === 0) return { enabled: true, keepRecentTokens: 20_000, reserveTokens: 16_384 };
  // 上下文超过 COMPACTION_TRIGGER_MAX_TOKENS 就压缩，不管模型窗口多大：大窗口模型按比例要涨到几十万 token 才压缩，
  // 每次请求都带着整段旧历史（2026-12 主对话平均 7 万、最长 17.6 万 token）。
  const reserveTokens = Math.max(
    Math.min(
      Math.max(4_096, Math.floor(contextWindow * 0.4)),
      Math.max(1_024, contextWindow - 1_024)
    ),
    contextWindow - COMPACTION_TRIGGER_MAX_TOKENS
  );
  const available = Math.max(1_024, contextWindow - reserveTokens);
  return {
    enabled: true,
    keepRecentTokens: Math.min(
      20_000,
      Math.max(512, Math.floor(available * 0.25)),
      Math.max(256, available - 256)
    ),
    reserveTokens
  };
}

export function positiveContextWindow(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export const piRuntimePaths = piCredentialPaths;

export function runtimeContext(db: RunnerDatabase, project: Project | undefined) {
  if (project) return {
    cwd: project.cwd,
    sessionDir: join(dirname(db.path), PI_RUNTIME_ROOT, "sessions")
  };
  const cwd = resolve(dirname(db.path), "..");
  return {
    cwd,
    sessionDir: join(cwd, RUNNER_RUNTIME_ROOT, RUNNER_SESSIONS_DIR, RUNNER_AGENT_DIR)
  };
}

export function ensureRuntimeProvider(
  sdk: SmokeRuntime,
  _modelRuntime: InstanceType<SmokeRuntime["pi"]["ModelRuntime"]>,
  agent: PiAgent
): RuntimeCleanup {
  if (!isLocalSmokeFauxAgent(agent)) return noopRuntimeCleanup;
  if (sdk.ai.getApiProvider(PI_SMOKE_FAUX_API)) return noopRuntimeCleanup;
  const provider = sdk.ai.registerFauxProvider({
    api: PI_SMOKE_FAUX_API,
    provider: PI_SMOKE_FAUX_PROVIDER,
    tokensPerSecond: 0
  });
  provider.setResponses([sdk.ai.fauxAssistantMessage(PI_SMOKE_FAUX_RESPONSE)]);
  return () => provider.unregister();
}

export function isLocalSmokeFauxAgent(agent: PiAgent): boolean {
  return agent.model_provider === PI_SMOKE_FAUX_PROVIDER && agent.model_id === PI_SMOKE_FAUX_MODEL;
}

export function noopRuntimeCleanup(): void {}

export function resolvePiModel(modelRegistry: PiModelRegistry, agent: PiAgent) {
  if (agent.model_provider === "" || agent.model_id === "") {
    throw new Error(`PI agent ${agent.id} has no configured model provider/model`);
  }
  const model = modelRegistry.find(agent.model_provider, agent.model_id);
  if (!model) {
    throw new Error(`PI agent ${agent.id} model is unavailable: ${agent.model_provider}/${agent.model_id}`);
  }
  return piRuntimeModelMetadata(model, agent);
}

export function piRuntimeModelMetadata(model: Model<any>, agent: PiAgent): Model<any> {
  const provider = knownModelProvider(agent.model_provider);
  const defaultCustomMetadata = isDefaultCustomModelMetadata(model);
  if (provider) {
    const builtIn = getModel(provider, agent.model_id as never);
    if (builtIn && defaultCustomMetadata) {
      return {
        ...model,
        name: builtIn.name,
        reasoning: builtIn.reasoning,
        thinkingLevelMap: builtIn.thinkingLevelMap,
        input: builtIn.input,
        cost: builtIn.cost,
        contextWindow: builtIn.contextWindow,
        maxTokens: builtIn.maxTokens,
        compat: model.compat ?? builtIn.compat
      };
    }
  }
  if (defaultCustomMetadata && isCustomOpenAIGptModel(model, agent)) {
    return { ...model, input: ["text", "image"] };
  }
  return model;
}

export function isCustomOpenAIGptModel(model: Model<any>, agent: PiAgent): boolean {
  return ["openai", "openai-codex"].includes(agent.model_provider) &&
    ["openai-responses", "openai-codex-responses"].includes(model.api) &&
    /^gpt(?:[-_.]|$)/i.test(agent.model_id);
}

export function knownModelProvider(provider: string): KnownProvider | undefined {
  return (getProviders() as string[]).includes(provider) ? provider as KnownProvider : undefined;
}

export function isDefaultCustomModelMetadata(model: Model<any>): boolean {
  return model.name === model.id &&
    model.reasoning === false &&
    model.contextWindow === 128000 &&
    model.maxTokens === 16384 &&
    model.input.length === 1 &&
    model.input[0] === "text" &&
    model.cost.input === 0 &&
    model.cost.output === 0 &&
    model.cost.cacheRead === 0 &&
    model.cost.cacheWrite === 0;
}

export function normalizeThinkingLevel(value: string): ThinkingLevel {
  return isThinkingLevel(value) ? value : "medium";
}

export function isThinkingLevel(value: string): value is ThinkingLevel {
  return ["off", "minimal", "low", "medium", "high", "xhigh"].includes(value);
}

export async function createOrRestorePiRuntime(
  db: RunnerDatabase,
  input: RuntimeSessionInput
): Promise<PiRuntimeResult> {
  const runtime = await createPiRuntimeSession(db, input);
  try {
    await ensurePiSessionFile(runtime.session);
    return {
      piSessionId: runtime.session.sessionId,
      sessionFile: runtime.session.sessionFile ?? ""
    };
  } finally {
    runtime.dispose();
  }
}

export async function createPiRuntimeSession(db: RunnerDatabase, sessionInput: RuntimeSessionInput) {
  // 后台会话换便宜档模型、封顶思考档；主人对话原样（pi/runtime/costRouting.ts）。
  const input: RuntimeSessionInput = { ...sessionInput, agent: runtimeAgentFor(db, sessionInput) };
  const context = runtimeContext(db, input.project);
  const toolProject = input.toolProject ?? input.project;
  const runtimeRoot = resolveDefaultRepoRoot(context.cwd);
  const sdk = await loadSmokeRuntime(runtimeRoot);
  const paths = piRuntimePaths(db);
  await mkdir(dirname(paths.authPath), { recursive: true });
  await mkdir(context.sessionDir, { recursive: true });

  const modelRuntime = await createPiModelRuntime(sdk.pi, {
    database: db,
    usageSource: runtimeCacheKey(input),
    authPath: paths.authPath,
    modelsPath: paths.modelsPath,
    refreshOnCreate: false
  });
  installStableCacheKey(modelRuntime, runtimeCacheKey(input));
  const cleanupRuntimeProvider = ensureRuntimeProvider(sdk, modelRuntime, input.agent);
  if (selectedCredentialSource(db) !== "codex_login" || input.agent.model_provider !== "openai-codex") {
    await installPiProviderSecretOverride(modelRuntime, paths.modelsPath, dirname(db.path), input.agent.model_provider);
  }
  const settingsManager = sdk.pi.SettingsManager.create(context.cwd, paths.agentDir);
  const model = resolvePiModel({ find: (provider, modelID) => modelRuntime.getModel(provider, modelID) }, input.agent);
  const compactionSettings = piRuntimeCompactionSettings(model);
  settingsManager.applyOverrides({
    compaction: input.promptProfile === "memory_reflection" ? { ...compactionSettings, enabled: false } : compactionSettings,
    ...(input.retry ? { retry: input.retry } : {})
  });
  const sessionManager = input.sessionFile
    ? sdk.pi.SessionManager.open(input.sessionFile, context.sessionDir, context.cwd)
    : sdk.pi.SessionManager.create(context.cwd, context.sessionDir, { id: input.conversationID });
  const toolContext = {
    auditSystemRestart: input.auditSystemRestart,
    authorization: input.authorization,
    bus: input.bus,
    cliConnectorDirs: input.cliConnectorDirs,
    codeAgentCatalog: input.codeAgentCatalog,
    continuations: input.continuations,
    conversationID: input.conversationID,
    config: input.config,
    delegationID: input.delegationID,
    env: input.env,
    heartbeatID: input.heartbeatID,
    issueID: input.issueID,
    issueQueryDefaultScope: defaultIssueQueryScope(input),
    notificationTarget: input.notificationTarget,
    onIssueEnqueued: input.onIssueEnqueued,
    providers: input.providers,
    restartDelayMs: input.restartDelayMs,
    restartProcess: input.restartProcess,
    source: input.source,
    sourceTurn: input.sourceTurn,
    supervisorManaged: input.supervisorManaged
  };
  const toolAuditInput = {
    conversationID: input.conversationID,
    delegationID: input.delegationID,
    heartbeatID: input.heartbeatID,
    issueID: input.issueID,
    projectID: toolProject?.id ?? input.project?.id
  };
  let runtimeTools: ReturnType<typeof createPiRuntimeToolKit>;
  try {
    runtimeTools = createPiRuntimeToolKit(db, toolProject, toolContext, {
      chatToolMode: input.chatToolMode,
      promptProfile: input.promptProfile,
      memoryReflection: input.memoryReflection,
      requiredTools: input.requiredTools
    });
    recordPiRuntimeToolRegistryAudit(db, toolAuditInput, runtimeTools.audit);
  } catch (error) {
    recordPiRuntimeToolRegistryAudit(db, toolAuditInput, unavailablePiRuntimeToolRegistryAudit(error));
    cleanupRuntimeProvider();
    throw new Error(`PI runtime tool registry unavailable: ${errorMessage(error)}`, { cause: error });
  }
  try {
    const systemPrompt = buildPiRuntimeSystemPrompt(input, db);
    const runtimeContextEnvelope = buildPiRuntimeContextEnvelope(db, input);
    recordPiRuntimeContextEnvelopeAudit(db, input, runtimeContextEnvelope, systemPrompt);
    const resourceLoader = await createPiRuntimeResourceLoader(sdk, db, input, {
      agentDir: paths.agentDir,
      cwd: context.cwd,
      piPackageDir: process.env.PI_PACKAGE_DIR,
      runtimeRoot,
      systemPrompt
    });
    const { session } = await sdk.pi.createAgentSession({
      cwd: context.cwd,
      agentDir: paths.agentDir,
      model,
      modelRuntime,
      resourceLoader,
      sessionManager,
      settingsManager,
      thinkingLevel: normalizeThinkingLevel(input.agent.thinking_level),
      tools: runtimeTools.tools,
      customTools: runtimeTools.customTools
    });
    const cleanupSdkAudit = installPiSdkToolAudit(db, session, {
      authorization: input.authorization,
      bus: input.bus,
      conversationID: input.conversationID,
      delegationID: input.delegationID,
      heartbeatID: input.heartbeatID,
      issueID: input.issueID,
      projectID: toolProject?.id ?? input.project?.id,
      readOnlyToolNames: runtimeTools.readOnlyToolNames,
      source: input.source,
      toolAuditTargets: runtimeTools.auditTargets
    });
    const cleanupContextBudgetObservation = installPiContextBudgetObservation(db, {
      ...input,
      projectID: toolProject?.id ?? input.project?.id
    }, {
      baseSystemPrompt: systemPrompt,
      compactionReserveTokens: compactionSettings.reserveTokens,
      resourceSnapshot: resourceLoader.snapshot(),
      runtimeContextEnvelope,
      session
    });
    if (input.agent.name !== "") session.setSessionName(input.agent.name);
    return {
      session,
      dispose: () => disposePiRuntimeSession(session, cleanupRuntimeProvider, () => {
        cleanupContextBudgetObservation();
        cleanupSdkAudit();
      })
    };
  } catch (error) {
    cleanupRuntimeProvider();
    throw error;
  }
}

export async function ensurePiSessionFile(session: {
  sessionFile?: string;
  sessionManager: { getEntries(): unknown[]; getHeader(): unknown };
}): Promise<void> {
  const file = session.sessionFile?.trim();
  const header = session.sessionManager.getHeader();
  if (!file || !header) return;
  const entries = [header, ...session.sessionManager.getEntries()];
  await mkdir(dirname(file), { recursive: true });
  try {
    await writeFile(file, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`, { flag: "wx" });
  } catch (error) {
    if (!isFileExistsError(error)) throw error;
  }
}

export function disposePiRuntimeSession(
  session: AgentSession,
  cleanupRuntimeProvider: RuntimeCleanup,
  cleanupSdkAudit: RuntimeCleanup = noopRuntimeCleanup
): void {
  try {
    cleanupSdkAudit();
    session.dispose();
  } finally {
    cleanupRuntimeProvider();
  }
}
