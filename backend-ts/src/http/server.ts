import { appPushHealth } from "../app/appPush.ts";
import type { RunnerConfig } from "../config/env.ts";
import type { AgenticWorkerClient } from "../agentic/protocol.ts";
import { parseListenAddress } from "../config/listenAddress.ts";
import { EventBus } from "../events/bus.ts";
import type { RunnerDatabase } from "../db/database.ts";
import type { ExecutorProvider, ExecutorProviderId } from "../providers/types.ts";
import type { ProviderRegistry } from "../providers/core/registry.ts";
import { createAuthTokenManager, requireBearerAuth, type AuthTokenManager } from "./auth.ts";
import { registerAuthTokenRoutes } from "./authTokenApi.ts";
import { withCompression } from "./compression.ts";
import { applyLocalCors, withCors } from "./cors.ts";
import { registerEventRoutes } from "./events.ts";
import { registerAppRoutes } from "./app/appApi.ts";
import { deviceToken, scopedDevice, registerDeviceTokenRoutes } from "./app/deviceTokens.ts";
import { AGENT_REPORT_PATH } from "./app/agentSessionApi.ts";
import { buildFeishuConnectorConfig } from "../integrations/feishu/feishu.ts";
import { attachFeishuNotificationObservers } from "../integrations/feishu/feishuNotifications.ts";
import { json, jsonError } from "./errors.ts";
import { registerExternalEventRoutes } from "./ingress/externalEventsApi.ts";
import { registerFeishuEventRoutes } from "./ingress/feishuEventsApi.ts";
import { registerFeishuSettingsRoutes } from "./settings/feishuSettingsApi.ts";
import { registerTelegramSettingsRoutes } from "./settings/telegramSettingsApi.ts";
import { registerImReplyOutboxRoutes } from "./ingress/imReplyOutboxApi.ts";
import { registerWebhookEventRoutes } from "./ingress/webhookEventsApi.ts";
import { registerGitEventRoutes } from "./ingress/gitEventsApi.ts";
import { registerTrackerEventRoutes } from "./ingress/trackerEventsApi.ts";
import { registerSourcePluginRoutes, type SourcePluginsApiContext } from "./settings/sourcePluginsApi.ts";
import { registerGitHubSettingsRoutes } from "./settings/githubSettingsApi.ts";
import type { FeishuMessageSender } from "../integrations/feishu/feishuOutboxDispatcherCompat.ts";
import type { createFeishuAgentBridge } from "../integrations/feishu/feishuAgentBridge.ts";
import type { PiOAuthContextOptions, PiOpenAICodexModelDiscovery } from "./pi/piOAuthApi.ts";
import type { EventRouterSourcePolicy } from "../pi/intake/eventRouter.ts";
import type { LlmIntakeModel } from "../pi/intake/llmIntake.ts";
import { registerReadApiRoutes } from "./readApi.ts";
import { instrumentLegacyCompatibilityResponse } from "./projects/legacyCompatibilityApi.ts";
import { registerRunnerSettingsRoutes } from "./settings/runnerSettingsApi.ts";
import { registerI18nRoutes } from "./i18nApi.ts";
import { registerPersonalAgentRoutes } from "./pi/personalAgentRoutes.ts";
import { registerNodesRoutes } from "./nodes/nodesApi.ts";
import { NodeHub } from "../nodes/hub.ts";
import { recordRequestPeerAddress } from "./peerAddress.ts";
import { createRouter, type Router } from "./router.ts";
import { buildRuntimeLogs, runtimeLogLineLimit } from "./system/systemLogs.ts";
import { staticWebResponse } from "./staticWeb.ts";
import { buildPiGuardianSystemStatus } from "./pi/piGuardianStatus.ts";
import { buildCompactSystemStatus, buildRuntimeDoctor, buildSystemStatus } from "./system/systemStatus.ts";
import { registerSystemRestartRoute, type SystemRestartAuditEvent } from "./system/systemRestartApi.ts";
import { registerProvidersCatalogRoute } from "./settings/providersCatalogApi.ts";
import { registerCodeAgentsRoutes } from "./settings/codeAgentsApi.ts";
import { setProjectLoopMaxParallelProjects } from "../runner/projectLoopManager.ts";
import type { FeishuConnectorConfig } from "../integrations/feishu/feishu.ts";
import type { FeishuReceiverStatus } from "../integrations/feishu/feishuReceiver.ts";
import type { ImChannelRegistry } from "../integrations/im/imChannelContracts.ts";
import { registerImChannelRoutes } from "./ingress/imChannelsApi.ts";
import type { TelegramConnectorConfig } from "../integrations/telegram/telegramTypes.ts";
import { registerReleaseUpdateRoutes } from "./settings/releaseUpdateApi.ts";
import type { ReleaseUpdateMonitor } from "../release/releaseUpdateMonitor.ts";
import type { GitHubIssueSyncRuntime } from "../integrations/github/issueSyncRuntime.ts";
import { cleanString } from "../util/values.ts";

type ServerRuntime = DefaultRouterOptions & { database: RunnerDatabase; startedAt?: Date };
type DefaultRouterOptions = PiOAuthContextOptions & {
  agenticClient?: AgenticWorkerClient;
  authTokenManager?: AuthTokenManager;
  auditSystemRestart?: (event: SystemRestartAuditEvent) => void;
  bus?: EventBus;
  codexSessionsDir?: string;
  localSkillHomeDir?: string;
  config?: RunnerConfig;
  database?: RunnerDatabase;
  readDatabase?: RunnerDatabase;
  feishuReceiverStatus?: () => FeishuReceiverStatus;
  interruptTimeoutMs?: number;
  imChannels?: ImChannelRegistry;
  nodeHub?: NodeHub;
  onFeishuConfigChanged?: (config: FeishuConnectorConfig) => Promise<void> | void;
  onTelegramConfigChanged?: (config: TelegramConnectorConfig) => Promise<void> | void;
  feishuAgentBridge?: ReturnType<typeof createFeishuAgentBridge>;
  feishuIntakeModel?: LlmIntakeModel;
  feishuIntakePolicy?: EventRouterSourcePolicy;
  feishuSender?: FeishuMessageSender;
  piOpenAICodexModelDiscovery?: PiOpenAICodexModelDiscovery;
  processGroupMemory?: { snapshot(): Record<string, unknown> };
  projectionWorker?: { snapshot(): Record<string, unknown> };
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
  /** P4：registry 装配后用于 status 投影（可选，W1 bridge 兼容窗口内不传也可用） */
  providersRegistry?: ProviderRegistry;
  restartDelayMs?: number;
  restartProcess?: () => void;
  releaseUpdateMonitor?: ReleaseUpdateMonitor;
  githubIssueSync?: GitHubIssueSyncRuntime;
  /** TD-2 / TD-5 第 4 节：来源插件运行时（只在 core 角色存在） */
  sourcePlugins?: SourcePluginsApiContext["runtime"];
  sourcePluginSecrets?: SourcePluginsApiContext["secrets"];
  role?: "all" | "core";
  supervisorManaged?: boolean;
  testBlockMs?: number;
  webhookSigningSecret?: string;
};

export function createDefaultRouter(runtime: DefaultRouterOptions = {}): Router {
  if (runtime.config) setProjectLoopMaxParallelProjects(runtime.config.runner.maxParallelProjects);
  const router = createRouter();
  const bus = runtime.bus ?? new EventBus();
  const nodeHub = runtime.nodeHub ?? new NodeHub();
  router.get("/health", () => json({ status: "ok" }));
  router.get("/api/health", () => json({ role: "core", status: "ok", ...(runtime.database ? { app_push: appPushHealth(runtime.database) } : {}) }));
  if (runtime.authTokenManager) registerAuthTokenRoutes(router, { manager: runtime.authTokenManager });
  if (runtime.agenticClient) {
    router.get("/api/system/agentic-health", async () => {
      try {
        return json(await runtime.agenticClient!.health());
      } catch {
        return jsonError(503, "Agentic Worker unavailable");
      }
    });
  }
  registerSystemRestartRoute(router, {
    audit: runtime.auditSystemRestart,
    providers: runtime.providers,
    restartDelayMs: runtime.restartDelayMs,
    restartProcess: runtime.restartProcess,
    supervisorManaged: runtime.supervisorManaged
  });
  if (runtime.config) registerReleaseUpdateRoutes(router, {
    checkUpdate: runtime.releaseUpdateMonitor?.checkNow,
    stateDir: runtime.config.stateDir
  });
  registerProvidersCatalogRoute(router, { database: runtime.database, nodeHub, providersRegistry: runtime.providersRegistry });
  if (runtime.imChannels) {
    registerImChannelRoutes(router, { registry: runtime.imChannels });
    for (const module of runtime.imChannels.list()) void module.notifications?.start();
  }
  registerEventRoutes(router, { bus });
  registerAppRoutes(router, runtime.database ? { ...runtime, nodeHub, database: runtime.database, bus } : undefined);
  if (runtime.database) registerDeviceTokenRoutes(router, runtime.database);
  if (!runtime.imChannels?.list().some((module) => module.callback?.path === "/api/integrations/feishu/events")) {
    registerFeishuEventRoutes(router, {
      agentBridge: runtime.feishuAgentBridge,
      bus,
      config: runtime.config?.integrations.feishu ?? buildFeishuConnectorConfig(),
      database: runtime.database,
      feishuIntakeModel: runtime.feishuIntakeModel,
      feishuIntakePolicy: runtime.feishuIntakePolicy,
      providers: runtime.providers
    });
  }
  if (runtime.database) {
    if (runtime.config && runtime.providers && runtime.providersRegistry) {
      registerCodeAgentsRoutes(router, {
        config: runtime.config,
        database: runtime.database,
        providers: runtime.providers,
        providersRegistry: runtime.providersRegistry
      });
    }
    if (!runtime.imChannels) {
      attachFeishuNotificationObservers({
        bus,
        config: runtime.config?.integrations.feishu,
        database: runtime.database,
        sender: runtime.feishuSender
      });
    }
    registerFeishuSettingsRoutes(router, {
      config: runtime.config,
      database: runtime.database,
      onConfigChanged: runtime.onFeishuConfigChanged
    });
    registerTelegramSettingsRoutes(router, {
      config: runtime.config,
      database: runtime.database,
      onConfigChanged: runtime.onTelegramConfigChanged
    });
    registerRunnerSettingsRoutes(router, {
      bus,
      config: runtime.config,
      database: runtime.database,
      providers: runtime.providers
    });
    registerI18nRoutes(router, { database: runtime.database });
    registerPersonalAgentRoutes(router, runtime.database);
    registerNodesRoutes(router, { database: runtime.database, hub: nodeHub, addr: runtime.config?.addr });
    registerExternalEventRoutes(router, { database: runtime.database });
    registerWebhookEventRoutes(router, {
      database: runtime.database,
      signingSecret: runtime.webhookSigningSecret
    });
    registerGitEventRoutes(router, { database: runtime.database });
    registerTrackerEventRoutes(router, { database: runtime.database, githubIssueSync: runtime.githubIssueSync });
    registerGitHubSettingsRoutes(router, { config: runtime.config, database: runtime.database, githubIssueSync: runtime.githubIssueSync });
    if (runtime.sourcePlugins) {
      registerSourcePluginRoutes(router, { database: runtime.database, runtime: runtime.sourcePlugins, secrets: runtime.sourcePluginSecrets });
    }
    registerImReplyOutboxRoutes(router, {
      config: runtime.config?.integrations.feishu,
      database: runtime.database,
      feishuSender: runtime.feishuSender,
      imChannels: runtime.imChannels
    });
    registerReadApiRoutes(router, {
      agenticClient: runtime.agenticClient,
      nodeHub,
      auditSystemRestart: runtime.auditSystemRestart,
      bus,
      codexSessionsDir: runtime.codexSessionsDir,
      config: runtime.config,
      database: runtime.database,
      readDatabase: runtime.readDatabase,
      interruptTimeoutMs: runtime.interruptTimeoutMs,
      piOpenAICodexModelDiscovery: runtime.piOpenAICodexModelDiscovery,
      piOpenAICodexOAuthLogin: runtime.piOpenAICodexOAuthLogin, piOAuthLoginTimeoutMs: runtime.piOAuthLoginTimeoutMs,
      piOAuthRuntime: runtime.piOAuthRuntime, localPiAgentDir: runtime.localPiAgentDir, localSkillHomeDir: runtime.localSkillHomeDir,
      providers: runtime.providers,
      providersRegistry: runtime.providersRegistry,
      restartDelayMs: runtime.restartDelayMs,
      restartProcess: runtime.restartProcess,
      supervisorManaged: runtime.supervisorManaged,
      webhookSigningSecret: runtime.webhookSigningSecret
    });
  }
  return router;
}

export async function startServer(
  config: RunnerConfig,
  runtime: ServerRuntime,
  router?: Router
): Promise<ReturnType<typeof Bun.serve>> {
  const address = parseListenAddress(config.addr);
  const authTokenManager = runtime.authTokenManager ?? await createAuthTokenManager(config);
  const activeRouter = router ?? createDefaultRouter({
    ...runtime,
    authTokenManager,
    codexSessionsDir: config.codexSessionsDir,
    config
  });
  registerControlledBlockRoute(activeRouter, runtime.testBlockMs ?? Number(Bun.env.XUANWU_TEST_BLOCK_MS ?? "0"));
  registerSystemStatusRoute(activeRouter, { authToken: authTokenManager.current(), config, ...runtime });
  registerSystemLogsRoute(activeRouter, { config });
  const handleRequest = createRequestHandler(activeRouter, authTokenManager, { database: runtime.database, webDir: config.webDir });
  return Bun.serve({
    hostname: address.hostname,
    idleTimeout: 120,
    port: address.port,
    fetch: (request, server) => {
      recordRequestPeerAddress(request, server);
      return handleRequest(request);
    }
  });
}

export function registerSystemLogsRoute(router: Router, context: { config: RunnerConfig }): void {
  router.get("/api/system/logs", async (request) => json(
    await buildRuntimeLogs(context.config, runtimeLogLineLimit(request))
  ));
}

export function registerSystemStatusRoute(
  router: Router,
  context: ServerRuntime & { authToken: string; config: RunnerConfig }
): void {
  const startedAt = context.startedAt ?? new Date();
  const statusContext = {
    authEnabled: context.authToken.trim() !== "",
    config: context.config,
    database: context.readDatabase ?? context.database,
    feishuReceiverStatus: context.feishuReceiverStatus,
    processGroupMemory: context.processGroupMemory,
    projectionWorker: context.projectionWorker,
    providersRegistry: context.providersRegistry,
    role: context.role ?? "all",
    startedAt,
    webhookSigningSecret: context.webhookSigningSecret
  };
  router.get("/api/system/status", (request) => json({
    ...(new URL(request.url).searchParams.get("compact") === "1"
      ? buildCompactSystemStatus(statusContext)
      : buildSystemStatus(statusContext)),
    pi_guardian: buildPiGuardianSystemStatus(context.readDatabase ?? context.database)
  }));
  router.get("/api/system/doctor", () => json(buildRuntimeDoctor(statusContext)));
}

function registerControlledBlockRoute(router: Router, blockMs: number): void {
  if (!Number.isInteger(blockMs) || blockMs <= 0) return;
  const boundedMs = Math.min(blockMs, 30_000);
  router.get(CONTROLLED_BLOCK_PATH, () => {
    Bun.sleepSync(boundedMs);
    return json({ blocked_ms: boundedMs, ok: true });
  });
}

type RequestHandlerOptions = { database?: RunnerDatabase; webDir?: string };
const CONTROLLED_BLOCK_PATH = "/api/system/test/block";

export function createRequestHandler(
  router: Router,
  authToken: string | AuthTokenManager,
  options: RequestHandlerOptions = {}
): (request: Request) => Promise<Response> {
  return async (request) => {
    const corsResponse = applyLocalCors(request);
    if (corsResponse) return corsResponse;
    let configuredToken: string;
    try {
      configuredToken = typeof authToken === "string"
        ? authToken
        : isApiPath(request) ? await authToken.refresh() : authToken.current();
    } catch {
      return withCors(request, jsonError(503, "remote access authentication is unavailable"));
    }
    const token = deviceToken(request);
    const device = token === null || !options.database ? null : scopedDevice(options.database, token);
    const path = new URL(request.url).pathname;
    const deviceAuth = token === null ? undefined
      : !device ? jsonError(401, "device pairing expired")
      // A dev-machine hook token may only post session reports; a phone token only reaches the app API.
      : device.scope === "agent_report" ? (path === AGENT_REPORT_PATH && request.method === "POST" ? null : jsonError(403, "agent report token is restricted to session reports"))
      : !path.startsWith("/api/app/") ? jsonError(403, "device token is restricted to app API")
      : null;
    const response = (token === null ? requireBearerAuth(request, configuredToken) : deviceAuth) ?? await routeOrStatic(router, request, options);
    return withCors(request, await withCompression(request, instrumentLegacyCompatibilityResponse(request, response, options.database)));
  };
}

async function routeOrStatic(router: Router, request: Request, options: RequestHandlerOptions): Promise<Response> {
  const response = await router.handle(request);
  if (!shouldTryStaticWeb(request, response, options.webDir)) return response;
  return await staticWebResponse(request, options.webDir ?? "") ?? response;
}

function shouldTryStaticWeb(request: Request, response: Response, webDir: string | undefined): boolean {
  return response.status === 404 && cleanString(webDir) !== "" && !isApiPath(request);
}

function isApiPath(request: Request): boolean {
  return new URL(request.url).pathname.startsWith("/api/");
}
