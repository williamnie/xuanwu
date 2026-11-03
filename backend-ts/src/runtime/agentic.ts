import { startCodexLoginMaintenance } from "../pi/runtime/codexLoginMaintenance.ts";
import { startMemoryReflectionWorker } from "../agentic/memoryReflectionWorker.ts";
import { startAgenticServer } from "../agentic/server.ts";
import { bunBuildInfo } from "../buildInfo.ts";
import { loadConfig } from "../config/env.ts";
import { openDatabase } from "../db/database.ts";
import { assertInternalCoreAddress } from "../serverRole.ts";
import { DEFAULT_CORE_ADDR } from "../config/webGateway.ts";
import { createAuthTokenManager } from "../http/auth.ts";
import { installCoreNodeReadProxy } from "../nodes/coreNodeReadProxy.ts";
import { reconcileStaleManagerCycleConversations } from "../runner/staleSessionReconciler.ts";

export async function startAgenticRuntime(args: string[]): Promise<void> {
  const config = loadConfig(args);
  assertInternalCoreAddress(config.addr, "Agentic Worker");
  const database = await openDatabase({
    dbPath: config.dbPath,
    stateDir: config.stateDir,
    writerBusyTimeoutMs: 5_000
  });
  const stopCodexLogin = startCodexLoginMaintenance(database, config);
  process.once("SIGTERM", stopCodexLogin);
  process.once("SIGINT", stopCodexLogin);
  const reconciliation = reconcileStaleManagerCycleConversations(database);
  const server = await startAgenticServer(config, database);
  // 节点连接只在 Core：PI 验收读取远程项目代码 / git 时经 Core 转发。
  const coreTokens = await createAuthTokenManager(config);
  installCoreNodeReadProxy({ coreAddr: Bun.env.XUANWU_CORE_ADDR?.trim() || DEFAULT_CORE_ADDR, authToken: coreTokens.refresh });
  const stopReflectionWorker = startMemoryReflectionWorker(database);
  installTerminationHandlers(server, database, stopReflectionWorker);
  console.log(JSON.stringify({
    build: bunBuildInfo(),
    listen: `${server.hostname}:${server.port}`,
    ok: true,
    reconciliation,
    role: "agentic",
    service: "xuanwu agentic worker"
  }));
}

function installTerminationHandlers(
  server: { stop(closeActiveConnections?: boolean): void },
  database: Awaited<ReturnType<typeof openDatabase>>,
  stopReflectionWorker: () => void
): void {
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.info(JSON.stringify({ event: "runner.shutdown_started", role: "agentic", signal }));
    stopReflectionWorker();
    server.stop(true);
    database.close();
    process.exit(0);
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
}
