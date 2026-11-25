import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { ProviderRuntimeConfig } from "../../config/env.ts";
import { splitCommand } from "../../config/env.providers.ts";
import { detectProviderCommand } from "../core/command.ts";
import type { ProviderRuntimeStatus } from "../types.ts";
import { cleanString, objectValue } from "../../util/values.ts";

export const DEFAULT_ANTIGRAVITY_COMMAND = "agy";
/** 玄武专属的 agy 数据目录（相对 ~/.gemini）：与用户自己的 agy 设置隔离，登录态共享。 */
export const DEFAULT_ANTIGRAVITY_APP_DATA_DIR = "xuanwu-agy";

export type AntigravityRuntimeProbe = {
  installed: boolean;
  ready: boolean;
  reason?: string;
  status: ProviderRuntimeStatus;
};

const versionCache = new Map<string, string>();

export function antigravityAppDataDir(config: Pick<ProviderRuntimeConfig, "configDir">): string {
  return cleanString(config.configDir) || DEFAULT_ANTIGRAVITY_APP_DATA_DIR;
}

export function antigravitySettingsPath(appDataDir: string, home = homedir()): string {
  return isAbsolute(appDataDir) ? join(appDataDir, "settings.json") : join(home, ".gemini", appDataDir, "settings.json");
}

/**
 * 强制 toolPermission=strict：每个工具调用都经 ACP 权限回调，由玄武执行策略决定。
 * 其余用户在该目录手动加的设置保留。
 */
export function ensureAntigravitySettings(appDataDir: string, home = homedir()): string {
  const path = antigravitySettingsPath(appDataDir, home);
  let current: Record<string, unknown> = {};
  try {
    current = objectValue(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    current = {};
  }
  if (current.toolPermission === "strict") return path;
  const next = { ...current, toolPermission: "strict" };
  mkdirSync(join(path, ".."), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
  return path;
}

export function antigravityVersion(command: string): string {
  const executable = splitCommand(command)[0] ?? "";
  if (!executable) return "";
  const cached = versionCache.get(executable);
  if (cached !== undefined) return cached;
  let version = "";
  try {
    const result = spawnSync(executable, ["--version"], { encoding: "utf8", timeout: 5000 });
    version = cleanString(result.stdout).split(/\s+/)[0] ?? "";
  } catch {
    version = "";
  }
  versionCache.set(executable, version);
  return version;
}

export function probeAntigravityRuntime(config: ProviderRuntimeConfig, activeSessions = 0): AntigravityRuntimeProbe {
  const command = cleanString(config.command) || DEFAULT_ANTIGRAVITY_COMMAND;
  const detected = detectProviderCommand(command);
  const version = detected.installed ? antigravityVersion(command) : "";
  const status: ProviderRuntimeStatus = {
    active_sessions: activeSessions,
    api_key_configured: false,
    auth_configured: detected.installed,
    auth_mode: "local-cli",
    auth_source: "agy-local-login",
    executable_ready: detected.installed,
    mode: "acp",
    ready: detected.installed,
    ...(detected.reason ? { reason: detected.reason } : {}),
    platform_profile: {
      app_data_dir: antigravityAppDataDir(config),
      cli_version: version,
      tool_permission: "strict"
    },
    version
  };
  return { installed: detected.installed, ready: detected.installed, ...(detected.reason ? { reason: detected.reason } : {}), status };
}
