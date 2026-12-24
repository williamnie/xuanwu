import { safeError } from "../util/text.ts";
import { GitHubIssueSyncRuntime } from "../integrations/github/issueSyncRuntime.ts";
import { type ReleaseUpdateMonitor, createReleaseUpdateMonitor } from "../release/releaseUpdateMonitor.ts";
import { reconcileStaleAgentSessions } from "../runner/staleSessionReconciler.ts";
import { recoverInProgressIssues } from "../runner/recovery.ts";
import { startProjectLoop, setProjectLoopMaxParallelProjects } from "../runner/projectLoopManager.ts";
import { AGENTIC_INITIAL_DELAY_MS, createPiAgenticScheduler, createPiGuardianScheduler, type PiAutoManageSchedulerInput } from "../runner/piAutoManageScheduler.ts";
import { reconcileStaleCodexProcessOwnership } from "../providers/codex/processLifecycle.ts";
import { type ProviderProcessLease, type ProviderRegistry, type RegisteredProvider, createProviderRegistry } from "../providers/core/registry.ts";
import type { CodexExecutorProvider } from "../providers/codex/provider.ts";
import { logProjectLoopError } from "../observability/issueRunDiagnostics.ts";
import { type ProcessResidentProbe, readProcessResidentBytes } from "../observability/darwinProcessMemory.ts";
import { ProcessGroupMemoryObserver, resolveRecoveredProcessGroupMemoryAlerts, writeProcessGroupMemoryAlert } from "../observability/processGroupMemory.ts";
import { type ImReceiverRuntime, createImReceiverRuntime } from "../integrations/im/imChannelContracts.ts";
import { createBuiltinImChannelRegistry, createFeishuChannelModule } from "../integrations/feishu/feishuChannelModule.ts";
import { BackgroundProjectionWorker } from "../events/projectionWorker.ts";
import { EventBus } from "../events/bus.ts";
import { closeAllMcpClients } from "../mcp/client/mcpClientPool.ts";
import { openDatabase } from "../db/database.ts";
import { loadConfig } from "../config/env.ts";
import type { AgenticWorkerClient } from "../agentic/protocol.ts";
import { IM_DEFAULT_MERGE_WINDOW_MS } from "../integrations/im/imMessageMerge.ts";
import { isPiConversationBusyError } from "../pi/runtime/piConversationBusy.ts";
import { observeActiveRunsWithoutProgress } from "../runner/activeRunProgressWatch.ts";
import { projectsAwaitingThreadRepair, releasePendingThreadFollowups } from "../domain/work/threadFollowups.ts";
import { createSourcePluginRuntime, startSourcePluginRuntime } from "./sourcePlugins.startup.ts";
import { GitHubIssueDelivery } from "../integrations/github/issueDelivery.ts";
import { assertInternalCoreAddress } from "../serverRole.ts";
import { startNodeHubRuntime } from "../nodes/hubRuntime.ts";
import { codexFactory } from "../providers/codex/factory.ts";
import { antigravityFactory } from "../providers/antigravity/factory.ts";
import { qoderFactory } from "../providers/qoder/factory.ts";
import { piFactory } from "../providers/pi/factory.ts";
import { claudeFactory } from "../providers/claude/factory.ts";
import { claudeProviderAppEvent } from "../providers/claude/provider.ts";
import { primeRuntimeObservability } from "../observability/runtimeObservability.ts";
import { feishuConnectorStatus } from "../integrations/feishu/feishu.ts";
import { createImGuardianAlertDelivery } from "../integrations/im/imGuardianAlerts.ts";
import type { ImConversationPromptProjection } from "../integrations/im/imConversationContext.ts";
import { createContactCommandHandler } from "../http/pi/piContactCommands.ts";
import { createTelegramChannelModule } from "../integrations/telegram/telegramChannelModule.ts";
import { primeProviderStatus } from "../http/system/systemStatus.ts";
import { startServer } from "../http/server.ts";
import { createAuthTokenManager } from "../http/auth.ts";
import { startDailyEventPrune } from "../events/maintenance/pruneSchedule.ts";
import { reconcileReservedImContextBindings } from "../db/repositories/imContextLifecycle.ts";
import { installUnhandledRejectionLogger } from "./unhandledRejection.ts";
import { openCoreDatabase } from "./coreDatabase.ts";
import { coldStartTrace } from "../benchmarks/coldStart.ts";
import { createHttpAgenticWorkerClient } from "../agentic/client.ts";
import { join } from "node:path";
import { startCodexLoginMaintenance } from "../pi/runtime/codexLoginMaintenance.ts";
import { startInboxTriageRuntime } from "./inboxTriage.startup.ts";
import { startMatterSessionRuntime } from "./matterSessions.startup.ts";

export function runtimeMemoryRows(
  runtimeStartedAt: string,
  runtime: ReturnType<CodexExecutorProvider["runtimeSnapshot"]>,
  agentic: ReturnType<AgenticWorkerClient["activity"]>,
  leases: readonly ProviderProcessLease[] = [],
  resident: ProcessResidentProbe = readProcessResidentBytes
) {
  const root = {
    command: `${runtimeStartedAt}\txuanwu-core`,
    pgid: process.pid,
    pid: process.pid,
    ppid: process.ppid,
    rss_bytes: process.memoryUsage.rss()
  };
  const rows = [root];
  // Agentic RSS and the Codex ownership rows are cached snapshots: re-read the
  // live size and drop processes that have already exited, so a stale snapshot
  // cannot keep counting memory that no longer exists.
  const live = <T extends { pid: number; rss_bytes: number }>(row: T): T | undefined => {
    const bytes = resident(row.pid);
    if (bytes === null) return undefined;
    return bytes === undefined ? row : { ...row, rss_bytes: bytes };
  };
  if (Number.isSafeInteger(agentic.worker_pid) && agentic.worker_pid! > 0 && agentic.worker_pid !== process.pid) {
    const worker = live({
      command: `${agentic.worker_started_at || "unknown"}\txuanwu-agentic`,
      pgid: agentic.worker_pid!,
      pid: agentic.worker_pid!,
      ppid: process.pid,
      rss_bytes: Math.max(0, agentic.worker_rss_bytes ?? 0)
    });
    if (worker) rows.push(worker);
  }
  const ownershipRows = (runtime?.process?.processes ?? []).flatMap((row) => {
    const current = live({ ...row, command: `${runtime?.process?.started_at}\t${rawProcessCommand(row.command)}` });
    return current ? [current] : [];
  });
  const known = new Set([root.pid, ...ownershipRows.map((row) => row.pid)]);
  const leaseRows = leases.filter((lease) => !known.has(lease.pid)).map((lease) => ({
    command: `${lease.startedAt}\t${lease.commandLabel}`,
    pgid: lease.pgid ?? lease.pid,
    pid: lease.pid,
    ppid: process.pid,
    rss_bytes: 0
  }));
  return [...rows, ...ownershipRows, ...leaseRows];
}

export function rawProcessCommand(command: string): string {
  return command.includes("\t") ? command.slice(command.indexOf("\t") + 1) : command;
}

export function installTerminationHandlers(
  providersRegistry: ProviderRegistry,
  database: Awaited<ReturnType<typeof openDatabase>>,
  readDatabase: Awaited<ReturnType<typeof openDatabase>>,
  server: { stop(closeActiveConnections?: boolean): void },
  processGroupMemory: ProcessGroupMemoryObserver,
  projectionWorker: BackgroundProjectionWorker,
  imReceiverRuntime: ImReceiverRuntime,
  releaseUpdateMonitor: ReleaseUpdateMonitor,
  githubIssueSync: GitHubIssueSyncRuntime,
  sourcePlugins?: { stop(): Promise<void> },
  stopInboxTriage?: () => Promise<void>
): void {
  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.info(JSON.stringify({ event: "runner.shutdown_started", role: "core", signal }));
    await stopInboxTriage?.();
    processGroupMemory.stop();
    projectionWorker.stop();
    releaseUpdateMonitor.stop();
    await githubIssueSync.stop();
    await imReceiverRuntime.stop();
    await sourcePlugins?.stop().catch(() => undefined);
    await closeAllMcpClients().catch(() => undefined);
    server.stop(true);
    await providersRegistry.stopAll();
    readDatabase.close();
    database.close();
    process.exit(0);
  };
  process.on("SIGINT", () => { void stop("SIGINT"); });
  process.on("SIGTERM", () => { void stop("SIGTERM"); });
}

export async function startAutoRunLoops(
  database: Awaited<ReturnType<typeof openDatabase>>,
  providers: Record<string, RegisteredProvider>,
  bus: EventBus,
  codexSessionsDir: string,
  config: ReturnType<typeof loadConfig>,
  processReconciliation: Awaited<ReturnType<typeof reconcileStaleCodexProcessOwnership>>,
  agenticClient: AgenticWorkerClient,
  processGroupMemory: ProcessGroupMemoryObserver,
  imChannels: ReturnType<typeof createBuiltinImChannelRegistry>,
  guardianAlertDelivery: import("../pi/guardian/guardianAlertDelivery.ts").GuardianAlertDelivery,
  nodeHub?: import("../nodes/hub.ts").NodeHub
): Promise<void> {
  await recoverInProgressIssues({ database }).catch((error) => {
    console.error(JSON.stringify({ ok: false, service: "xuanwu backend-ts", error: safeError(error) }));
  });
  reconcileStaleAgentSessions(database, processReconciliation, new Date(), { reconcileManagerConversations: false });
  const projects = database.sqlite.query<{ id: string }, []>(
    "select id from projects where auto_run=1 order by sort_order asc, created_at asc, id asc"
  ).all();
  for (const project of projects) startProjectLoop({ bus, database, providers, onError: logProjectLoopError }, project.id);
  const schedulerInput: PiAutoManageSchedulerInput = {
    bus,
    codexSessionsDir,
    config,
    database,
    decideIssueAcceptance: (card) => {
      if (!agenticClient.decideIssueAcceptance) throw new Error("Agentic Worker does not support issue acceptance");
      return agenticClient.decideIssueAcceptance(card);
    },
    reviewIssueDispatch: agenticClient.reviewIssueDispatch
      ? (request) => agenticClient.reviewIssueDispatch!(request)
      : undefined,
    providers,
    imChannels,
    guardianAlertDelivery,
    nodeHub,
    onError: (error) => {
      console.error(JSON.stringify({ ok: false, service: "xuanwu backend-ts", error: safeError(error) }));
    },
    runSupervisorDecision: (context) => agenticClient.decideSupervisor(context),
    runWithinActivity: (operation) => processGroupMemory.runMaintenance(operation)
  };
  createPiGuardianScheduler(schedulerInput).start();
  createPiAgenticScheduler({ ...schedulerInput, initialDelayMs: AGENTIC_INITIAL_DELAY_MS }).start();
}

export { logProjectLoopError };

export async function startCoreRuntime(args: string[], role: "all" | "core"): Promise<void> {
  installUnhandledRejectionLogger();
  const loadedConfig = loadConfig(args);
  const config = role === "core" ? { ...loadedConfig, webDir: "" } : loadedConfig;
  if (role === "core") assertInternalCoreAddress(config.addr);
  coldStartTrace("config_loaded");
  const database = await openCoreDatabase({ dbPath: config.dbPath, stateDir: config.stateDir });
  const reconciledContextBindings = reconcileReservedImContextBindings(database);
  if (reconciledContextBindings > 0) {
    console.info(JSON.stringify({ event: "im.context_bindings_reconciled", rows: reconciledContextBindings }));
  }
  const readDatabase = await openDatabase({ readonlyImportPath: database.path });
  const authTokenManager = await createAuthTokenManager(config);
  const agenticClient = role === "core"
    ? createHttpAgenticWorkerClient({ addr: config.agenticAddr, authTokenProvider: authTokenManager.refresh })
    : (await import("../agentic/embeddedClient.ts")).createEmbeddedAgenticWorkerClient(database);
  coldStartTrace("database_opened");
  const bus = new EventBus();
  const projectionWorker = new BackgroundProjectionWorker(database);
  const codexOwnershipFile = join(config.stateDir, "codex-process-ownership.json");
  const processReconciliation = await reconcileStaleCodexProcessOwnership(codexOwnershipFile);
  // W1 receipt cutover: provider_request_ref/result_json are the authoritative
  // im_reply receipts. Idempotent backfill promotes historical rows that only
  // carry the legacy feishu_message_id compat carrier.
  const { backfillImReplyProviderRequestRef } = await import("../db/repositories/imReplyOutboxDispatch.ts");
  const backfilled = backfillImReplyProviderRequestRef(database);
  if (backfilled > 0) {
    console.info(JSON.stringify({ event: "im.outbox_receipt_backfill", rows: backfilled }));
  }
  // P7：registry 装配——codex factory 编译期内置；/api/providers 与 system status 由 registry 投影。
  const providersRegistry = createProviderRegistry();
  if (config.providers.codex) {
    providersRegistry.registerFactory(codexFactory({
      appEventSink: (event) => bus?.publish(event),
      ownershipFile: codexOwnershipFile,
      generateTitle: async (input, signal) => {
        const { generateSessionTitle } = await import("../pi/runtime/sessionTitleGenerator.ts");
        return generateSessionTitle(database, input, signal);
      }
    }));
  }
  if (config.providers.claude) {
    providersRegistry.registerFactory(claudeFactory({
      eventSink: (event) => bus?.publish(claudeProviderAppEvent(event)),
      stateDir: config.stateDir
    }));
  }
  if (config.providers["pi-coding-agent"]) {
    providersRegistry.registerFactory(piFactory({ command: config.providers["pi-coding-agent"].command ?? "pi" }));
  }
  if (config.providers.qoder) providersRegistry.registerFactory(qoderFactory({}));
  if (config.providers.antigravity) providersRegistry.registerFactory(antigravityFactory({}));
  await providersRegistry.startConfigured(config.providers as Record<string, { enabled?: boolean } & Record<string, unknown>>);
  const stopCodexLoginMaintenance = startCodexLoginMaintenance(database, config, providersRegistry);
  process.once("SIGTERM", stopCodexLoginMaintenance);
  process.once("SIGINT", stopCodexLoginMaintenance);
  const providers = providersRegistry.readyProviders();
  const runtimeStartedAt = new Date().toISOString();
  const providerRuntime = () => {
    const codex = providers.codex as (RegisteredProvider & { runtimeSnapshot?: CodexExecutorProvider["runtimeSnapshot"] }) | undefined;
    return codex?.runtimeSnapshot?.();
  };
  const providerLeases = () => providersRegistry.collectProcessLeases();
  const processGroupMemory = new ProcessGroupMemoryObserver({
    activeRuns: () => database.sqlite.query<{ count: number }, []>(
      "select count(*) as count from issue_runs where ended_at=''"
    ).get()?.count ?? 0,
    agenticActivity: agenticClient.activity,
    // The observer uses non-suspending proc_pid_rusage for physical footprint.
    // Keep process discovery allocation-free on the HTTP loop while retaining
    // provider descendants from the lifecycle-owned runtime snapshot.
    inspect: () => runtimeMemoryRows(runtimeStartedAt, providerRuntime(), agenticClient.activity(), providerLeases()),
    onAlert: (alert) => writeProcessGroupMemoryAlert(database, alert),
    onRecovery: (recovery) => resolveRecoveredProcessGroupMemoryAlerts(database, recovery),
    providerRuntime,
    reclaimMemory: () => Bun.gc(true)
  });
  processGroupMemory.start();
  const sessionReconciliation = reconcileStaleAgentSessions(
    database,
    processReconciliation,
    new Date(),
    { reconcileManagerConversations: role === "all" }
  );
  coldStartTrace("providers_initialized");
  setProjectLoopMaxParallelProjects(config.runner.maxParallelProjects);
  const runSupervisorConversation = async ({ channelContext, channelContextProjection, conversationId, prompt, targetIssueId, targetProjectId, targetProjectSource, title }: {
    channelContext: string; channelContextProjection?: ImConversationPromptProjection; conversationId: string; prompt: string; targetIssueId?: number; targetProjectId: string; targetProjectSource?: string; title: string;
  }) => {
    const { runPiConversationPrompt, waitForPiConversationIdle } = await import("../http/pi/piConversationApi.ts");
    const run = () => runPiConversationPrompt({ bus, database, providers }, {
      channelContext,
      channelContextProjection,
      clearProjectId: true,
      conversationId,
      projectId: "",
      prompt,
      targetProjectId,
      targetProjectSource,
      targetIssueId,
      title
    });
    let result: Awaited<ReturnType<typeof run>>;
    try {
      result = await run();
    } catch (error) {
      // A turn started elsewhere (Web, continuation) holds the conversation:
      // wait for it rather than reporting the Supervisor as unavailable.
      if (!isPiConversationBusyError(error) || !await waitForPiConversationIdle(conversationId)) throw error;
      result = await run();
    }
    return { conversationId: result.conversation_id, targetProjectId, text: result.text };
  };
  const contactCommand = createContactCommandHandler({ bus, database, providers });
  const steerSupervisorConversation = async (conversationId: string, text: string, said: string) => {
    const { steerOwnerMessage } = await import("../http/pi/piConversationOwnerStop.ts");
    return await steerOwnerMessage({ bus, database, providers }, conversationId, text, said) === "steered";
  };
  const feishuModule = createFeishuChannelModule({
    bus,
    config: () => config.integrations.feishu,
    contactCommand,
    database,
    providers,
    mergeWindowMs: IM_DEFAULT_MERGE_WINDOW_MS,
    runSupervisorConversation,
    steerSupervisorConversation
  });
  const telegramModule = createTelegramChannelModule({
    bus,
    config: () => config.integrations.telegram,
    contactCommand,
    database,
    providers,
    mergeWindowMs: IM_DEFAULT_MERGE_WINDOW_MS,
    runSupervisorConversation,
    steerSupervisorConversation
  });
  const imChannels = createBuiltinImChannelRegistry({ feishu: feishuModule.module, telegram: telegramModule.module });
  const releaseUpdateMonitor = createReleaseUpdateMonitor({
    database,
    feishuConfig: () => config.integrations.feishu,
    imChannels,
    telegramConfig: () => config.integrations.telegram
  });
  const guardianAlertDelivery = createImGuardianAlertDelivery({
    database,
    fallback: feishuModule.guardianAlertDelivery,
    feishuConfigured: () => feishuConnectorStatus(config.integrations.feishu).enabled === true,
    imChannels,
    telegramConfig: () => config.integrations.telegram
  });
  const imReceiverRuntime = createImReceiverRuntime(imChannels);
  const githubIssueDelivery = new GitHubIssueDelivery({ database, providers, bus });
  const githubIssueSync = new GitHubIssueSyncRuntime({ config: config.integrations.github,
    stateDir: config.stateDir, runtime: { database, providers, bus },
    advanceDelivery: (record, policy, client) => githubIssueDelivery.advance(record, policy, client) });
  coldStartTrace("connectors_initialized");
  await primeRuntimeObservability(readDatabase).catch((error) => {
    console.warn(JSON.stringify({
      event: "runner.runtime_observability_prime_failed",
      error: safeError(error)
    }));
  });
  primeProviderStatus(config);
  const nodeHubRuntime = startNodeHubRuntime({
    bus,
    database,
    onNodeOnline: (projectIds) => {
      for (const projectId of projectIds) startProjectLoop({ bus, database, providers, onError: logProjectLoopError }, projectId);
    }
  });
  const sourcePluginRuntime = createSourcePluginRuntime(database, config.stateDir, bus);
  const server = await startServer(config, {
    agenticClient,
    authTokenManager,
    bus,
    database,
    nodeHub: nodeHubRuntime.hub,
    readDatabase,
    feishuAgentBridge: feishuModule.agentBridge,
    feishuReceiverStatus: () => feishuModule.receiverStatus(),
    imChannels,
    onFeishuConfigChanged: (next) => feishuModule.onConfigChanged?.(next),
    onTelegramConfigChanged: (next) => telegramModule.onConfigChanged?.(next),
    processGroupMemory,
    projectionWorker,
    providers,
    providersRegistry,
    releaseUpdateMonitor,
    githubIssueSync,
    sourcePlugins: sourcePluginRuntime.runtime,
    sourcePluginSecrets: sourcePluginRuntime.secrets,
    role
  });
  const sourcePlugins = startSourcePluginRuntime(sourcePluginRuntime.runtime);
  const stopTriage = startInboxTriageRuntime(database, bus, { actionContext: { config, providers, startProjectLoop } });
  const stopMatterSessions = startMatterSessionRuntime(database, bus, { chat: { config, providers, providersRegistry } });
  const stopInboxTriage = async () => { stopMatterSessions(); await stopTriage(); };
  installTerminationHandlers(providersRegistry, database, readDatabase, server, processGroupMemory, projectionWorker, imReceiverRuntime, releaseUpdateMonitor, githubIssueSync, sourcePlugins, stopInboxTriage);
  coldStartTrace("http_routes_registered");
  void imReceiverRuntime.start().catch((error) => {
    console.error(JSON.stringify({ ok: false, service: "xuanwu backend-ts", component: "im-receiver-runtime", error: safeError(error) }));
  });
  projectionWorker.start();
  void import("../http/pi/piConversationTranscript.ts").then(({ backfillPiConversationTitles }) => backfillPiConversationTitles(database))
    .catch(error => console.warn(JSON.stringify({ event: "pi.conversation_title_backfill_failed", error: safeError(error) })));
  // 每天凌晨按保留期清理历史日志与孤儿投影，库体积不随使用持续增长（定时器 unref，不阻止退出）。
  startDailyEventPrune(database);
  releaseUpdateMonitor.start();
  githubIssueSync.start();
  // Work-thread maintenance: follow-ups that arrived while their Work was
  // running become a repair attempt once that attempt ends; busy runs that
  // make no progress are observed for later Supervisor review.
  const threadFollowupTimer = setInterval(() => {
    try {
      const projects = new Set([...releasePendingThreadFollowups(database), ...projectsAwaitingThreadRepair(database)]);
      for (const projectId of projects) startProjectLoop({ bus, database, providers, onError: logProjectLoopError }, projectId);
    } catch (error) {
      console.warn(JSON.stringify({ event: "runner.thread_followup_release_failed", error: safeError(error) }));
    }
    try {
      // Observe-only: records busy-but-stuck runs the Supervisor never examines.
      observeActiveRunsWithoutProgress(database);
    } catch (error) {
      console.warn(JSON.stringify({ event: "runner.active_run_watch_failed", error: safeError(error) }));
    }
  }, 30_000);
  threadFollowupTimer.unref?.();
  void startAutoRunLoops(
    database, providers, bus, config.codexSessionsDir, config, processReconciliation,
    agenticClient,
    processGroupMemory,
    imChannels,
    guardianAlertDelivery, nodeHubRuntime.hub
  );
  coldStartTrace("scheduler_watchdog_initialized");

  console.log(JSON.stringify({
    ok: true,
    service: "xuanwu backend-ts",
    role,
    listen: `${server.hostname}:${server.port}`,
    config: {
      addr: config.addr,
      agenticAddr: config.agenticAddr,
      stateDir: config.stateDir,
      dbPath: database.path,
      webDir: role === "all" ? config.webDir : ""
    },
    lifecycle_reconciliation: sessionReconciliation
  }, null, 2));
}
