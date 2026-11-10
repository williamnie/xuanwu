import { attachAttachmentPrefetch } from "../pi/inbox/attachmentPrefetch.ts";
import { attachDirectoryRefresh } from "../pi/circle/personDirectory.ts";
import type { RunnerDatabase } from "../db/database.ts";
import type { EventBus } from "../events/bus.ts";
import { publishInboxChatUpdated } from "../http/pi/piInboxApi.ts";
import { SourcePluginRuntime } from "../integrations/sourcePlugins/sourcePluginRuntime.ts";
import { createDatabaseSecretService, type SecretService } from "../security/secrets/service.ts";

/**
 * TD-2 7.1：来源插件运行时只在 core 进程里运行（core.startup 只由 core / all 角色调用）。
 * 先装配（供 HTTP 设置接口使用，TD-5 第 4 节），再在后台启动；
 * 启动失败不影响 core 其他部分；单个插件的失败由 Supervisor 记健康并进 Attention。
 */
export function createSourcePluginRuntime(database: RunnerDatabase, stateDir: string, bus?: EventBus): {
  runtime: SourcePluginRuntime;
  secrets: () => SecretService;
} {
  let secrets: SecretService | undefined;
  const secretService = () => (secrets ??= createDatabaseSecretService(database, { stateDir }));
  const runtime = new SourcePluginRuntime({
    db: database,
    stateDir,
    supervisor: bus ? { onInboxChatChanged: (chatId) => publishInboxChatUpdated(bus, chatId, "message") } : undefined,
    resolveSecret: (ref) => secretService().resolve(ref)
  });
  // issue 开工时把附件清单里勾选的先取进中心缓存（personal-agent-experience 10.4）。
  attachAttachmentPrefetch({ database, stateDir, fetch: (source, ref, outDir) => runtime.media(source, ref, outDir) });
  // 圈子里的组织关系：每 6 小时查一批最近联系过、还没查或已过期的人（personal-agent-experience 10.5）。
  attachDirectoryRefresh(database, () => runtime.sourcesWith("directory"), (source, keys, groups) => runtime.directory(source, keys, groups), {
    supportsGroupNames: source => runtime.registry.get(source)?.plugin_id === "dingtalk",
    onGroupNamed: id => publishInboxChatUpdated(bus, id, "chat_label")
  });
  return { runtime, secrets: secretService };
}

export function startSourcePluginRuntime(runtime: SourcePluginRuntime): SourcePluginRuntime {
  // 不阻塞 core 启动：预检（依赖、auth.check）可能要几秒。
  void runtime.start().catch((error) => {
    console.error(JSON.stringify({ event: "source_plugins.runtime_start_failed", error: error instanceof Error ? error.message : String(error) }));
  });
  return runtime;
}
