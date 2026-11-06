/**
 * 插件一次性命令（history / send / media / directory）的启动参数与环境变量，从 PluginSupervisor 拆出。
 */
import { HISTORY_TIMEOUT_DEFAULT_MS, SEND_TIMEOUT_DEFAULT_MS, type ActionCommand } from "./pluginActions.ts";
import { DIRECTORY_TIMEOUT_DEFAULT_MS } from "./pluginDirectory.ts";
import { hostBaseEnv, settingsEnv } from "./pluginEnv.ts";
import { MEDIA_TIMEOUT_DEFAULT_MS } from "./pluginMedia.ts";
import type { PluginSupervisorOptions } from "./pluginSupervisorOptions.ts";

export type ActionKind = "history" | "send" | "media" | "directory";

const DEFAULT_TIMEOUTS: Record<ActionKind, number> = {
  history: HISTORY_TIMEOUT_DEFAULT_MS, send: SEND_TIMEOUT_DEFAULT_MS, media: MEDIA_TIMEOUT_DEFAULT_MS, directory: DIRECTORY_TIMEOUT_DEFAULT_MS
};

export function pluginActionCommand(options: PluginSupervisorOptions, kind: ActionKind): ActionCommand {
  const spec = options.plugin.manifest.source[kind];
  if (!spec) throw new Error(`plugin ${options.plugin.id} does not support ${kind}`);
  const record = options.registry.get(options.instanceId);
  if (!record) throw new Error(`plugin instance ${options.instanceId} is not installed`);
  const override = kind === "history" ? options.historyTimeoutMs : kind === "send" ? options.sendTimeoutMs : undefined;
  return {
    cwd: options.plugin.dir,
    command: spec.command,
    env: pluginEnv(options, record.settings, record.secret_refs, ""),
    timeoutMs: override ?? spec.timeout_ms ?? DEFAULT_TIMEOUTS[kind]
  };
}

export function pluginEnv(
  options: PluginSupervisorOptions, settings: Parameters<typeof settingsEnv>[1], secretRefs: Record<string, string>, cursor: string
): Record<string, string> {
  const secrets: Record<string, string> = {};
  for (const [key, ref] of Object.entries(secretRefs)) {
    if (!options.resolveSecret) throw new Error(`secret setting ${key} requires a secret store`);
    secrets[key] = options.resolveSecret(ref);
  }
  return {
    ...hostBaseEnv(),
    ...settingsEnv(options.plugin.manifest.settings ?? [], settings, secrets),
    XUANWU_CURSOR: cursor,
    XUANWU_SOURCE: options.instanceId
  };
}
