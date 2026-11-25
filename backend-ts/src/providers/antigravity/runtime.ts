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
/** agy 自己的默认数据目录（相对 ~/.gemini）：不配 appDataDir 时玄武与用户共用它的设置与会话。 */
export const AGY_DEFAULT_APP_DATA_DIR = "antigravity-cli";
/** agy 未写 toolPermission 时的默认档位。 */
const AGY_DEFAULT_TOOL_PERMISSION = "request-review";

export type AntigravityRuntimeProbe = {
  installed: boolean;
  ready: boolean;
  reason?: string;
  status: ProviderRuntimeStatus;
};

const versionCache = new Map<string, string>();

/**
 * shared：沿用用户自己的 agy 目录与 toolPermission，会话与终端里的 agy 互通；
 * isolated：配置了 appDataDir，玄武独占该目录并强制 strict，所有策略都可执行。
 */
export type AntigravityDataMode = { appDataDir: string; isolated: boolean };

export function antigravityDataMode(config: Pick<ProviderRuntimeConfig, "configDir">): AntigravityDataMode {
  const configured = cleanString(config.configDir);
  return configured ? { appDataDir: configured, isolated: true } : { appDataDir: AGY_DEFAULT_APP_DATA_DIR, isolated: false };
}

export function antigravityAppDataDir(config: Pick<ProviderRuntimeConfig, "configDir">): string {
  return antigravityDataMode(config).appDataDir;
}

/** `agy acp` 的参数：共用模式不带 --app-data-dir，完全沿用 agy 默认。 */
export function antigravityAcpArgs(mode: AntigravityDataMode): string[] {
  return mode.isolated ? ["acp", "--app-data-dir", mode.appDataDir] : ["acp"];
}

/** 实际生效的 toolPermission：隔离模式恒为 strict；共用模式读用户的 settings.json。 */
export function antigravityToolPermission(mode: AntigravityDataMode, home = homedir()): string {
  if (mode.isolated) return "strict";
  try {
    const settings = objectValue(JSON.parse(readFileSync(antigravitySettingsPath(mode.appDataDir, home), "utf8")));
    return cleanString(settings.toolPermission) || AGY_DEFAULT_TOOL_PERMISSION;
  } catch {
    return AGY_DEFAULT_TOOL_PERMISSION;
  }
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

export function probeAntigravityRuntime(config: ProviderRuntimeConfig, activeSessions = 0, home = homedir()): AntigravityRuntimeProbe {
  const mode = antigravityDataMode(config);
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
      app_data_dir: mode.appDataDir,
      cli_version: version,
      data_mode: mode.isolated ? "isolated" : "shared",
      tool_permission: antigravityToolPermission(mode, home)
    },
    version
  };
  return { installed: detected.installed, ready: detected.installed, ...(detected.reason ? { reason: detected.reason } : {}), status };
}
