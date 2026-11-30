import { isExecutable, findInPath } from "../../util/fs.ts";
import type { ProviderStatus, CheckStatus, SystemStatusContext } from "./systemStatus.ts";
import { isSensitiveFieldName } from "../../security/redactionRegistry.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { codexAppServerRpcTimeoutMs } from "../../providers/codex/jsonRpc.ts";
import { statusFromRegistry } from "../../providers/core/status.ts";
import type { ExecutorCapability } from "../../providers/types.ts";
import type { ProviderRuntimeConfig, RunnerConfig } from "../../config/env.ts";
import { statSync } from "node:fs";
import { inspectClaudeCliAuth } from "../../providers/claude/cliProvider.ts";
import { claudeAuthenticationStatus } from "../../providers/claude/auth.ts";
import { CLAUDE_AGENT_SDK_VERSION, resolveClaudeSdkExecutable } from "../../providers/claude/provider.ts";
import type { ProviderRegistry } from "../../providers/core/registry.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import type { FeishuReceiverStatus } from "../../integrations/feishu/feishuReceiver.ts";
import { feishuConnectorStatus } from "../../integrations/feishu/feishu.ts";
import { codexAppIntegrationStatus } from "../../config/codexServer.ts";
import { bunBuildInfo } from "../../buildInfo.ts";
import { basename, isAbsolute, relative } from "node:path";

export const commandVersionCache = new Map<string, string>();

/** P4：ProviderStatusEntry → 兼容 ProviderStatus 形状（doctor/UI 无需修改）。 */
export function registryStatusEntry(entry: ReturnType<typeof statusFromRegistry>[number]): ProviderStatus {
  return {
    id: entry.id,
    label: entry.label,
    role: "executor",
    status: entry.state,
    available: entry.available,
    enabled: entry.enabled,
    capabilities: [...entry.capabilities],
    command: "",
    cli: { available: entry.available, mode: "provider_registry" },
    cwd_configured: false,
    env_keys: [],
    secrets: {},
    settings_mode: "provider_registry",
    timeout_ms: 0,
    registry_state: entry.state,
    ready: entry.ready,
    support_level: entry.supportLevel,
    ...(entry.authSource === undefined ? {} : { auth_source: entry.authSource }),
    ...(entry.runtimeVersion === undefined ? {} : { runtime_version: entry.runtimeVersion }),
    ...(entry.failure === undefined ? {} : { failure: entry.failure })
  };
}

export function providerEntry(input: {
  capabilities: ExecutorCapability[];
  config: ProviderRuntimeConfig;
  defaultModel?: string;
  id: string;
  label: string;
  settingsMode: string;
}) {
  const cli = cliStatus(input.config);
  return {
    id: input.id,
    label: input.label,
    role: "executor",
    status: cli.available ? "available" : "missing",
    available: cli.available,
    enabled: true,
    capabilities: input.capabilities,
    command: redactSensitiveText(input.config.command),
    cli,
    cwd_configured: input.config.cwd.trim() !== "",
    ...(input.defaultModel === undefined ? {} : { default_model: redactSensitiveText(input.defaultModel) }),
    env_keys: diagnosticEnvKeys(input.config.env),
    secrets: { api_key: { configured: hasConfiguredApiKey(input.config.env, input.id) } },
    settings_mode: input.settingsMode,
    timeout_ms: input.config.timeoutMs,
    ...(input.id === "codex" ? { effective_rpc_timeout_ms: codexAppServerRpcTimeoutMs(input.config.timeoutMs) } : {})
  };
}

export function cliStatus(config: ProviderRuntimeConfig): Record<string, unknown> & { available: boolean } {
  const command = redactSensitiveText(config.command.trim());
  if (command === "") return { command: "", available: false, error: "command is empty" };
  const binary = firstCommandPart(command);
  const path = findExecutable(binary, config.env);
  const base = { command, available: path !== "" };
  if (path === "") return { ...base, error: `exec: "${binary}" not found in PATH` };
  const version = commandVersion(path, config.env);
  return { ...base, path: redactSensitiveText(path), ...(version === "" ? {} : { version }) };
}

export function firstCommandPart(command: string): string {
  const match = command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/)?.[0] ?? "";
  return unquoteArg(match);
}

export function unquoteArg(value: string): string {
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) return value.slice(1, -1);
  return value;
}

export function findExecutable(command: string, env: Record<string, string>): string {
  if (command === "") return "";
  if (command.includes("/")) return isExecutable(command) ? command : "";
  const overridePath = env.PATH;
  if (overridePath !== undefined) return findInPath(command, overridePath);
  return Bun.which(command) ?? findInPath(command, Bun.env.PATH ?? "");
}

export function commandVersion(path: string, env: Record<string, string>): string {
  const key = commandVersionCacheKey(path, env);
  if (commandVersionCache.has(key)) return commandVersionCache.get(key) ?? "";
  try {
    const result = Bun.spawnSync([path, "--version"], { env: { ...Bun.env, ...env }, stderr: "pipe", stdout: "pipe" });
    const value = result.exitCode === 0
      ? redactSensitiveText(new TextDecoder().decode(result.stdout).trim())
      : "";
    commandVersionCache.set(key, value);
    return value;
  } catch {
    commandVersionCache.set(key, "");
    return "";
  }
}

export function commandVersionCacheKey(path: string, env: Record<string, string>): string {
  let modifiedAt = 0;
  try {
    modifiedAt = statSync(path).mtimeMs;
  } catch {
    // Executable availability is reported separately; a missing stat simply
    // gets a short-lived empty-version cache entry.
  }
  return `${path}\0${modifiedAt}\0${env.PATH ?? ""}`;
}

export function codexCapabilities(): ExecutorCapability[] {
  return ["issue_execution", "sessions", "resume_session", "interrupt", "approvals", "model_list"];
}

export function claudeCapabilities(): ExecutorCapability[] {
  return ["issue_execution", "sessions", "resume_session", "interrupt"];
}

export function diagnosticEnvKeys(env: Record<string, string>): string[] {
  return Object.keys(env).filter((key) => !isSensitiveFieldName(key)).sort();
}

export function hasConfiguredApiKey(env: Record<string, string>, provider: string): boolean {
  const keys = provider === "claude"
    ? ["ANTHROPIC_API_KEY"]
    : ["CODEX_API_KEY", "OPENAI_API_KEY"];
  return keys.some((key) => (env[key] ?? (provider === "claude" ? "" : Bun.env[key]) ?? "").trim() !== "");
}

export function safeApiBaseSummary(value: string): string {
  const text = value.trim();
  if (text === "") return "default_anthropic_endpoint";
  try {
    const url = new URL(text);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "configured_invalid";
    const hasPrivatePath = url.pathname.replace(/\/+$/, "") !== "";
    return `${url.protocol}//${url.host}${hasPrivatePath ? "/…" : "/"}`;
  } catch {
    return "configured_invalid";
  }
}

export function roundedMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function summarizeRuntimePath(path: string, stateDir: string): string {
  const cleanPath = path.trim();
  const cleanStateDir = stateDir.trim();
  if (cleanPath === "") return "";
  if (cleanStateDir !== "") return summarizeRelativePath(cleanPath, cleanStateDir);
  return `<${basename(cleanPath) || "path"}>`;
}

export function serviceStatus(startedAt: Date, role: "all" | "core" = "all"): Record<string, unknown> {
  const build = bunBuildInfo();
  const memory = process.memoryUsage();
  return {
    alive: true,
    name: "xuanwu backend-ts",
    runtime: "bun",
    role,
    bun_version: build.bun_version,
    version: build.version,
    build,
    memory: {
      array_buffers_bytes: memory.arrayBuffers,
      external_bytes: memory.external,
      heap_total_bytes: memory.heapTotal,
      heap_used_bytes: memory.heapUsed,
      rss_bytes: memory.rss
    },
    started_at: startedAt.toISOString()
  };
}

export function databaseStatus(database: RunnerDatabase): CheckStatus {
  try {
    database.sqlite.query("select 1 as ok").get();
    return { ok: true };
  } catch {
    return { ok: false, error: "database query failed" };
  }
}

export function configStatus(context: SystemStatusContext): Record<string, unknown> {
  return {
    addr: context.config.addr,
    role: context.role ?? "all",
    db_path: summarizeRuntimePath(context.database.path, context.config.stateDir),
    auth_enabled: context.authEnabled,
    origin_policy: "local_only",
    codex_server_mode: context.config.codexServer.mode,
    max_parallel_projects: context.config.runner.maxParallelProjects,
    web_mode: context.config.webDir.trim() === "" ? "api_only" : "external",
    web_dir: summarizeRuntimePath(context.config.webDir, context.config.stateDir)
  };
}

export function securityWarnings(addr: string, authEnabled: boolean): Array<Record<string, string>> {
  const warnings: Array<Record<string, string>> = [];
  if (bindsAllInterfaces(addr)) {
    warnings.push({ code: "bind_all_interfaces", message: "service listens on all interfaces" });
  }
  if (!authEnabled) {
    warnings.push({ code: "auth_disabled", message: "API bearer token auth is disabled" });
  }
  return warnings;
}

export function codexStatus(config: RunnerConfig): Record<string, unknown> {
  const codex = config.providers.codex;
  const command = redactSensitiveText(codex?.command ?? "");
  const capabilities = codexCapabilities();
  const app = codexAppIntegrationStatus(config.codexServer.appCommand);
  return {
    command,
    command_ok: command.trim() !== "",
    server_mode: config.codexServer.mode,
    cli_command: redactSensitiveText(config.codexServer.cliCommand),
    app_command: redactSensitiveText(config.codexServer.appCommand),
    app,
    capability_summary: capabilities.join(","),
    capabilities,
    app_server: "not_checked",
    model_list: "not_checked"
  };
}

export function providerStatus(config: RunnerConfig, registry?: ProviderRegistry): ProviderStatus[] {
  if (registry) return statusFromRegistry(registry.list()).map(registryStatusEntry);
  const out = [];
  const codex = config.providers.codex;
  if (codex) out.push(providerEntry({
    capabilities: codexCapabilities(),
    config: codex,
    id: "codex",
    label: "Codex",
    settingsMode: `runner_settings:${config.codexServer.mode}`
  }));
  const claude = config.providers.claude;
  if (claude) out.push(claudeProviderEntry(claude));
  return out;
}

export function claudeProviderEntry(config: ProviderRuntimeConfig) {
  const mode = config.mode ?? "sdk";
  const executableReady = resolveClaudeSdkExecutable() !== "";
  if (mode === "cli-fallback") {
    const base = providerEntry({
        capabilities: claudeCapabilities(),
        config,
        defaultModel: config.model ?? "",
        id: "claude",
        label: "Claude Code",
        settingsMode: config.authMode === "local-cli" ? "local_claude_cli_login" : "runner_env_to_claude_cli"
      });
    const authMode = config.authMode ?? "local-cli";
    const authentication = claudeAuthenticationStatus(config);
    const localCli = authMode === "local-cli" ? inspectClaudeCliAuth(config) : undefined;
    const authConfigured = localCli ? localCli.logged_in : authentication.configured;
    const ready = base.cli.available && authConfigured;
    return {
      ...base,
      status: ready ? "available" : base.cli.available ? "configuration_required" : "missing",
      available: ready,
      api_base_url_summary: safeApiBaseSummary(config.apiBaseUrl ?? config.env.ANTHROPIC_BASE_URL ?? ""),
      api_key_configured: hasConfiguredApiKey(config.env, "claude"),
      auth_configured: authConfigured,
      auth_mode: authMode,
      auth_source: authMode === "local-cli" ? "local_cli" : authentication.source,
      ...(localCli ? { local_cli: localCli } : {}),
      mode,
      ready,
      ...(!ready && base.cli.available ? { readiness_reason: authMode === "local-cli"
        ? "Claude CLI local login is unavailable"
        : authentication.reason || "Claude CLI environment authentication is unavailable" } : {}),
      sdk: { executable_ready: executableReady, installed: true, ready: false, version: CLAUDE_AGENT_SDK_VERSION }
    };
  }
  const apiKeyConfigured = hasConfiguredApiKey(config.env, "claude");
  const authentication = claudeAuthenticationStatus(config);
  const ready = authentication.configured && executableReady;
  const readinessReason = !authentication.configured
    ? authentication.reason || "Claude SDK authentication is not configured"
    : !executableReady
      ? "Claude SDK native executable is unavailable"
      : "";
  return {
    id: "claude",
    label: "Claude Agent SDK",
    role: "executor",
    status: ready ? "available" : "configuration_required",
    available: ready,
    enabled: true,
    capabilities: claudeCapabilities(),
    command: "bundled:@anthropic-ai/claude-agent-sdk",
    cli: { available: false, mode: "not_used" },
    cwd_configured: config.cwd.trim() !== "",
    default_model: redactSensitiveText(config.model ?? ""),
    env_keys: diagnosticEnvKeys(config.env),
    secrets: { api_key: { configured: apiKeyConfigured } },
    settings_mode: authentication.mode === "platform-profile"
      ? "anthropic_platform_profile"
      : "runner_env_to_anthropic_sdk",
    timeout_ms: config.timeoutMs,
    api_base_url_summary: safeApiBaseSummary(config.apiBaseUrl ?? config.env.ANTHROPIC_BASE_URL ?? ""),
    api_key_configured: apiKeyConfigured,
    auth_configured: authentication.configured,
    auth_mode: authentication.mode,
    auth_source: authentication.source,
    ...(authentication.platform_profile ? { platform_profile: authentication.platform_profile } : {}),
    mode,
    ready,
    ...(readinessReason ? { readiness_reason: readinessReason } : {}),
    sdk: { executable_ready: executableReady, installed: true, ready, version: CLAUDE_AGENT_SDK_VERSION }
  };
}

export function connectorStatus(config: RunnerConfig, receiver?: FeishuReceiverStatus): Array<Record<string, unknown>> {
  const status = feishuConnectorStatus(config.integrations.feishu);
  return receiver ? [{ ...status, runtime: receiver }] : [status];
}

export function summarizeRelativePath(path: string, stateDir: string): string {
  const relativePath = relative(stateDir, path);
  if (relativePath === "") return "<stateDir>";
  if (isSafeRelativePath(relativePath)) return `<stateDir>/${relativePath.replaceAll("\\", "/")}`;
  return `<${basename(path) || "path"}>`;
}

export function isSafeRelativePath(path: string): boolean {
  return !path.startsWith("..") && !isAbsolute(path);
}

export function bindsAllInterfaces(addr: string): boolean {
  const clean = addr.trim();
  return clean.startsWith(":") || clean.startsWith("0.0.0.0:") || clean.startsWith("[::]:");
}
