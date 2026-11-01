import type { RunnerDatabase } from "../db/database.ts";
import type { EventBus } from "../events/bus.ts";
import { publishInboxChatUpdated } from "../http/pi/piInboxApi.ts";
import { SourcePluginRuntime } from "../integrations/sourcePlugins/sourcePluginRuntime.ts";
import { createDatabaseSecretService, type SecretService } from "../security/secrets/service.ts";

/**
 * TD-2 7.1：来源插件运行时只在 core 进程里运行（core.startup 只由 core / all 角色调用）。
 * 启动失败不影响 core 其他部分；单个插件的失败由 Supervisor 记健康并进 Attention。
 */
export function startSourcePluginRuntime(database: RunnerDatabase, stateDir: string, bus?: EventBus): SourcePluginRuntime {
  let secrets: SecretService | undefined;
  const runtime = new SourcePluginRuntime({
    db: database,
    stateDir,
    supervisor: bus ? { onInboxChatChanged: (chatId) => publishInboxChatUpdated(bus, chatId, "message") } : undefined,
    resolveSecret: (ref) => (secrets ??= createDatabaseSecretService(database, { stateDir })).resolve(ref)
  });
  // 不阻塞 core 启动：预检（依赖、auth.check）可能要几秒。
  void runtime.start().catch((error) => {
    console.error(JSON.stringify({ event: "source_plugins.runtime_start_failed", error: error instanceof Error ? error.message : String(error) }));
  });
  return runtime;
}
