import type { ProviderRuntimeConfig } from "../../config/env.ts";
import { localSettingsPath, updateLocalSettingsFile } from "../../config/localSettings.ts";
import type { ProviderRegistry, RegistryEntry } from "../core/registry.ts";
import { asProviderId } from "../types.ts";
import { bt } from "../../i18n/text.ts";

export const CLAUDE_MODES = ["sdk", "herdr", "cli-fallback"] as const;
export type ClaudeMode = (typeof CLAUDE_MODES)[number];

export function parseClaudeMode(value: unknown): ClaudeMode {
  if ((CLAUDE_MODES as readonly string[]).includes(String(value))) return value as ClaudeMode;
  throw new Error(bt("b.providers.claude.modeSwitch.1"));
}

/**
 * 在进程内切换 Claude 运行方式（中心与节点共用）：写入本机设置文件，再重建 provider 实例。
 * 调用方负责确认没有运行中的 Claude 任务；herdr 实例停止时只断开 hooks，终端保留。
 * herdr 只复用本机 CLI 登录，因此同时把认证方式固定为 local-cli。
 */
export async function switchClaudeMode(input: {
  registry: ProviderRegistry;
  config: ProviderRuntimeConfig;
  stateDir: string;
  mode: ClaudeMode;
}): Promise<RegistryEntry> {
  const { registry, config, stateDir, mode } = input;
  await updateLocalSettingsFile(localSettingsPath(stateDir), (settings) => ({
    ...settings,
    providers: { ...settings.providers, claude: { ...settings.providers?.claude, mode } }
  }));
  config.mode = mode;
  if (mode === "herdr") config.authMode = "local-cli";
  const id = asProviderId("claude");
  if (config.enabled === false) return registry.describe(id);
  await registry.setEnabled(id, false, config);
  return await registry.setEnabled(id, true, config);
}
