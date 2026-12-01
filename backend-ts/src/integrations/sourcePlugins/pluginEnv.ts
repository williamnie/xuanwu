/**
 * TD-2 7.2 最小环境与 4.3 设置传递：只给 PATH/HOME/LANG/TZ，加插件设置与 XUANWU_CURSOR/XUANWU_SOURCE。
 * 不给玄武自己的任何环境变量和凭据。设置值经环境变量传入，不拼进命令行。
 */
import { buildAllowedEnv } from "../../pi/intake/cliToolRunnerSupport.ts";
import { runBoundedProcess } from "../../util/boundedProcess.ts";
import type { CliCommandTemplate } from "../../pi/intake/cliConnectorManifest.ts";
import type { ConnectorSetting } from "../../pi/intake/connectorManifestV1.ts";
import type { SourcePluginSettingValue } from "../../db/repositories/sourcePlugins.ts";
import type { CatalogPlugin } from "./pluginCatalog.ts";

export const HOST_ENV_ALLOWLIST = ["HOME", "LANG", "TZ"];

/**
 * 官方插件脚本用 Bun（TD-2 第 11 节），但用户机器上不一定装了 bun。宿主跑在 bun 上时直接用同一个 bun；
 * 宿主是 `bun build --compile` 出来的二进制时，用自己加 BUN_BE_BUN=1 充当 bun。两种情况都不依赖 PATH，
 * 插件与宿主同一版本。
 */
export function resolvePluginCommand(
  executable: string, env: Record<string, string>, execPath = process.execPath, compiled = isCompiledBinary()
): { executable: string; env: Record<string, string> } {
  if (executable !== "bun") return { executable, env };
  if (/(^|[\\/])bun(\.exe)?$/.test(execPath)) return { executable: execPath, env };
  if (compiled) return { executable: execPath, env: { ...env, BUN_BE_BUN: "1" } };
  return { executable, env };
}

function isCompiledBinary(): boolean {
  return Bun.main.startsWith("/$bunfs/") || /^[A-Z]:[\\/]~BUN[\\/]/.test(Bun.main);
}

export function hostBaseEnv(source: Record<string, string | undefined> = process.env): Record<string, string> {
  return buildAllowedEnv(source, HOST_ENV_ALLOWLIST);
}

/**
 * 设置 → 环境变量：text/select/secret 原样；bool 为 `true`/`false`；list/multi 为 JSON 字符串数组。
 * 未设置且没有默认值的项不出现在环境里。
 */
export function settingsEnv(
  settings: ConnectorSetting[], values: Record<string, SourcePluginSettingValue>, secrets: Record<string, string> = {}
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const setting of settings) {
    if (setting.type === "secret") {
      if (secrets[setting.key] !== undefined) env[setting.key] = secrets[setting.key]!;
      continue;
    }
    const value = setting.key in values ? values[setting.key] : setting.default;
    if (value === undefined) continue;
    env[setting.key] = Array.isArray(value) ? JSON.stringify(value) : typeof value === "boolean" ? String(value) : value;
  }
  return env;
}

/** 新安装时的设置初值；升级时按 key 保留旧值，新增 key 取默认值，删除的 key 丢弃。 */
export function mergeSettings(
  settings: ConnectorSetting[], previous: Record<string, SourcePluginSettingValue> = {}
): { values: Record<string, SourcePluginSettingValue>; dropped: string[] } {
  const values: Record<string, SourcePluginSettingValue> = {};
  for (const setting of settings) {
    if (setting.type === "secret") continue;
    if (setting.key in previous) values[setting.key] = previous[setting.key]!;
    else if (setting.default !== undefined) values[setting.key] = setting.default;
  }
  const known = new Set(settings.map((setting) => setting.key));
  return { values, dropped: Object.keys(previous).filter((key) => !known.has(key)) };
}

/** 校验一项设置值的类型；返回错误信息或空串。 */
export function settingValueError(setting: ConnectorSetting, value: unknown): string {
  if (setting.type === "secret") return "secret settings are stored as secret:// references";
  if (setting.type === "bool") return typeof value === "boolean" ? "" : "must be a boolean";
  if (setting.type === "text") return typeof value === "string" ? "" : "must be a string";
  if (setting.type === "select") {
    if (typeof value !== "string") return "must be a string";
    return setting.options?.includes(value) ? "" : "must be one of options";
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return "must be a string array";
  if (setting.type === "multi" && value.some((item) => !setting.options?.includes(item))) return "must only contain values from options";
  return "";
}

/** `requires[]`：只检测程序在不在（可带检测命令）。返回缺失项。 */
export async function missingRequirements(plugin: CatalogPlugin, env = hostBaseEnv()): Promise<string[]> {
  const missing: string[] = [];
  for (const requirement of plugin.manifest.requires ?? []) {
    if (!requirement.bin.includes("/") && Bun.which(requirement.bin, { PATH: env.PATH ?? "" }) === null) {
      missing.push(requirement.bin);
      continue;
    }
    if (requirement.check) {
      const result = await runPluginCommand(plugin, requirement.check, { env, timeoutMs: 10_000 });
      if (result.status !== 0) missing.push(requirement.bin);
    }
  }
  return missing;
}

export type PluginCommandResult = { status: number | null; stdout: string; stderr: string; error?: string };

/** 一次性命令（setup、auth.check、requires 检测）：插件目录为工作目录、最小环境、带超时。 */
export async function runPluginCommand(
  plugin: CatalogPlugin, command: CliCommandTemplate, options: { env?: Record<string, string>; timeoutMs: number; input?: string }
): Promise<PluginCommandResult> {
  const resolved = resolvePluginCommand(command.executable, options.env ?? hostBaseEnv());
  const result = await runBoundedProcess({
    command: resolved.executable,
    args: command.args ?? [],
    cwd: plugin.dir,
    env: resolved.env,
    input: options.input ?? "",
    stdoutLimit: 64 * 1024,
    stderrLimit: 4 * 1024,
    timeoutMs: options.timeoutMs
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, error: result.error?.message };
}
