import { type ConfigKey, type Env, type ConfigOverrides, cleanValue, ENV_KEYS, type CliConnectorConfig, type ProviderRuntimeOverrides, type ProviderRuntimeConfig, parseEnvOverrides, buildProviderRuntimeConfig, parseBoolean, type CodexServerConfig, type QoderAuthMode } from "./env.ts";
import { escapeRegExp } from "../util/text.ts";
import type { GitLabConnectorConfigInput } from "../integrations/gitlab/config.ts";
import type { GitHubConnectorConfigInput } from "../integrations/github/config.ts";
import type { TelegramConfigInput } from "../integrations/telegram/telegramTypes.ts";
import type { FeishuConfigInput } from "../integrations/feishu/feishu.ts";
import { delimiter } from "node:path";
import { registerSecretForRedaction } from "../security/redactionRegistry.ts";
import { readFileSync } from "node:fs";
import { defaultCodexAppCommand, defaultCodexAppEnv, defaultCodexCliCommand, normalizeCodexServerMode } from "./codexServer.ts";

export const FLAG_KEYS: Record<string, ConfigKey> = {
  "--addr": "addr",
  "--agentic-addr": "agenticAddr",
  "--state-dir": "stateDir",
  "--db": "dbPath",
  "--auth-token": "authToken",
  "--auth-token-file": "authTokenFile",
  "--codex-sessions-dir": "codexSessionsDir",
  "--web-dir": "webDir",
  "--codex-server-mode": "codexServerMode",
  "--codex-cmd": "codexCommand",
  "--codex-app-cmd": "codexAppCommand",
  "--codex-cwd": "codexCwd",
  "--codex-env": "codexEnv",
  "--codex-enabled": "codexEnabled",
  "--codex-timeout-ms": "codexTimeoutMs",
  "--max-parallel-projects": "runnerMaxParallelProjects",
  "--cli-connector-dirs": "cliConnectorDirs",
  "--claude-cmd": "claudeCommand",
  "--claude-cwd": "claudeCwd",
  "--claude-env": "claudeEnv",
  "--claude-enabled": "claudeEnabled",
  "--claude-mode": "claudeMode",
  "--claude-auth-mode": "claudeAuthMode",
  "--claude-api-base-url": "claudeApiBaseUrl",
  "--claude-api-path": "claudeApiPath",
  "--claude-platform-config-dir": "claudePlatformConfigDir",
  "--claude-platform-profile": "claudePlatformProfile",
  "--claude-model": "claudeModel",
  "--claude-timeout-ms": "claudeTimeoutMs",
  "--pi-cmd": "piCommand",
  "--pi-cwd": "piCwd",
  "--pi-enabled": "piEnabled",
  "--pi-env": "piEnv",
  "--pi-timeout-ms": "piTimeoutMs",
  "--antigravity-cmd": "antigravityCommand",
  "--antigravity-app-data-dir": "antigravityConfigDir",
  "--antigravity-enabled": "antigravityEnabled",
  "--antigravity-model": "antigravityModel",
  "--antigravity-timeout-ms": "antigravityTimeoutMs",
  "--qoder-cmd": "qoderCommand",
  "--qoder-config-dir": "qoderConfigDir",
  "--qoder-auth-mode": "qoderAuthMode",
  "--qoder-credential-ref": "qoderCredentialRef",
  "--qoder-enabled": "qoderEnabled",
  "--qoder-model": "qoderModel",
  "--qoder-timeout-ms": "qoderTimeoutMs"
};

export function readEnvOverrides(env: Env): ConfigOverrides {
  return {
    addr: cleanValue(env[ENV_KEYS.addr]),
    agenticAddr: cleanValue(env[ENV_KEYS.agenticAddr]),
    stateDir: cleanValue(env[ENV_KEYS.stateDir]),
    dbPath: cleanValue(env[ENV_KEYS.dbPath]),
    authToken: cleanValue(env[ENV_KEYS.authToken]),
    authTokenFile: cleanValue(env[ENV_KEYS.authTokenFile]),
    codexSessionsDir: cleanValue(env[ENV_KEYS.codexSessionsDir]),
    webDir: cleanValue(env[ENV_KEYS.webDir]),
    codexServerMode: cleanValue(env[ENV_KEYS.codexServerMode]),
    codexCommand: cleanValue(env[ENV_KEYS.codexCommand]),
    codexAppCommand: cleanValue(env[ENV_KEYS.codexAppCommand]),
    codexCwd: cleanValue(env[ENV_KEYS.codexCwd]),
    codexEnv: cleanValue(env[ENV_KEYS.codexEnv]),
    codexEnabled: cleanValue(env[ENV_KEYS.codexEnabled]),
    codexTimeoutMs: cleanValue(env[ENV_KEYS.codexTimeoutMs]),
    runnerMaxParallelProjects: cleanValue(env[ENV_KEYS.runnerMaxParallelProjects]),
    claudeCommand: cleanValue(env[ENV_KEYS.claudeCommand]),
    claudeCwd: cleanValue(env[ENV_KEYS.claudeCwd]),
    cliConnectorDirs: cleanValue(env[ENV_KEYS.cliConnectorDirs]),
    claudeEnv: cleanValue(env[ENV_KEYS.claudeEnv]),
    claudeEnabled: cleanValue(env[ENV_KEYS.claudeEnabled]),
    claudeMode: cleanValue(env[ENV_KEYS.claudeMode]),
    claudeAuthMode: cleanValue(env[ENV_KEYS.claudeAuthMode]),
    claudeApiBaseUrl: cleanValue(env[ENV_KEYS.claudeApiBaseUrl]) ?? cleanValue(env.ANTHROPIC_BASE_URL),
    claudeApiPath: cleanValue(env[ENV_KEYS.claudeApiPath]),
    claudeApiKey: claudeApiKeyFromEnv(env),
    claudeApiKeyFile: cleanValue(env[ENV_KEYS.claudeApiKeyFile]),
    claudePlatformConfigDir: cleanValue(env[ENV_KEYS.claudePlatformConfigDir]) ?? cleanValue(env.ANTHROPIC_CONFIG_DIR),
    claudePlatformProfile: cleanValue(env[ENV_KEYS.claudePlatformProfile]) ?? cleanValue(env.ANTHROPIC_PROFILE),
    claudeAuthToken: cleanValue(env.ANTHROPIC_AUTH_TOKEN),
    claudeOauthToken: cleanValue(env.CLAUDE_CODE_OAUTH_TOKEN),
    claudeModel: cleanValue(env[ENV_KEYS.claudeModel]),
    claudeTimeoutMs: cleanValue(env[ENV_KEYS.claudeTimeoutMs]),
    piCommand: cleanValue(env[ENV_KEYS.piCommand]),
    piCwd: cleanValue(env[ENV_KEYS.piCwd]),
    piEnabled: cleanValue(env[ENV_KEYS.piEnabled]),
    piEnv: cleanValue(env[ENV_KEYS.piEnv]),
    piTimeoutMs: cleanValue(env[ENV_KEYS.piTimeoutMs]),
    antigravityCommand: cleanValue(env[ENV_KEYS.antigravityCommand]),
    antigravityConfigDir: cleanValue(env[ENV_KEYS.antigravityConfigDir]),
    antigravityEnabled: cleanValue(env[ENV_KEYS.antigravityEnabled]),
    antigravityModel: cleanValue(env[ENV_KEYS.antigravityModel]),
    antigravityTimeoutMs: cleanValue(env[ENV_KEYS.antigravityTimeoutMs]),
    qoderCommand: cleanValue(env[ENV_KEYS.qoderCommand]),
    qoderConfigDir: cleanValue(env[ENV_KEYS.qoderConfigDir]),
    qoderAuthMode: cleanValue(env[ENV_KEYS.qoderAuthMode]),
    qoderCredentialRef: cleanValue(env[ENV_KEYS.qoderCredentialRef]),
    qoderEnabled: cleanValue(env[ENV_KEYS.qoderEnabled]),
    qoderModel: cleanValue(env[ENV_KEYS.qoderModel]),
    qoderPat: cleanValue(env.QODER_PERSONAL_ACCESS_TOKEN),
    qoderTimeoutMs: cleanValue(env[ENV_KEYS.qoderTimeoutMs]),
    feishuAllowedChatIds: cleanValue(env[ENV_KEYS.feishuAllowedChatIds]),
    feishuAllowedUserIds: cleanValue(env[ENV_KEYS.feishuAllowedUserIds]),
    feishuAppId: cleanValue(env[ENV_KEYS.feishuAppId]),
    feishuAppSecret: cleanValue(env[ENV_KEYS.feishuAppSecret]),
    feishuDefaultChatId: cleanValue(env[ENV_KEYS.feishuDefaultChatId]),
    feishuDefaultUserId: cleanValue(env[ENV_KEYS.feishuDefaultUserId]),
    feishuEncryptKey: cleanValue(env[ENV_KEYS.feishuEncryptKey]),
    feishuProjectMappings: cleanValue(env[ENV_KEYS.feishuProjectMappings]),
    feishuReceiveMode: cleanValue(env[ENV_KEYS.feishuReceiveMode]),
    feishuVerificationToken: cleanValue(env[ENV_KEYS.feishuVerificationToken]),
    telegramAllowedChatIds: cleanValue(env[ENV_KEYS.telegramAllowedChatIds]),
    telegramAllowedUserIds: cleanValue(env[ENV_KEYS.telegramAllowedUserIds]),
    telegramBotToken: cleanValue(env[ENV_KEYS.telegramBotToken]),
    telegramBotTokenRef: cleanValue(env[ENV_KEYS.telegramBotTokenRef]),
    telegramDefaultChatId: cleanValue(env[ENV_KEYS.telegramDefaultChatId]),
    telegramEnabled: cleanValue(env[ENV_KEYS.telegramEnabled]),
    telegramGetMeCacheTtlSeconds: cleanValue(env[ENV_KEYS.telegramGetMeCacheTtlSeconds]),
    telegramPollTimeoutSeconds: cleanValue(env[ENV_KEYS.telegramPollTimeoutSeconds]),
    telegramProjectMappings: cleanValue(env[ENV_KEYS.telegramProjectMappings]),
    githubApiUrl: cleanValue(env[ENV_KEYS.githubApiUrl]),
    githubGraphqlUrl: cleanValue(env[ENV_KEYS.githubGraphqlUrl]),
    githubServerUrl: cleanValue(env[ENV_KEYS.githubServerUrl]),
    githubToken: cleanValue(env[ENV_KEYS.githubToken]),
    githubTokenRef: cleanValue(env[ENV_KEYS.githubTokenRef]),
    gitlabApiUrl: cleanValue(env[ENV_KEYS.gitlabApiUrl]),
    gitlabServerUrl: cleanValue(env[ENV_KEYS.gitlabServerUrl]),
    gitlabToken: cleanValue(env[ENV_KEYS.gitlabToken]),
    gitlabTokenRef: cleanValue(env[ENV_KEYS.gitlabTokenRef])
  };
}

export function parseCliOverrides(argv: string[]): ConfigOverrides {
  const overrides: ConfigOverrides = {};
  for (let index = 0; index < argv.length; index += 1) {
    const parsed = parseFlag(argv, index);
    overrides[parsed.key] = parsed.value;
    index = parsed.index;
  }
  return overrides;
}

export function parseFlag(argv: string[], index: number): { key: ConfigKey; value: string; index: number } {
  const arg = argv[index];
  const [flag, inlineValue] = arg.split("=", 2);
  const key = FLAG_KEYS[flag];
  if (!key) throw new Error(`Unknown config argument: ${arg}`);
  const value = inlineValue ?? argv[index + 1];
  if (cleanValue(value) === undefined) throw new Error(`Missing value for ${flag}`);
  return { key, value, index: inlineValue === undefined ? index + 1 : index };
}

export function stripCommand(argv: string[]): string[] {
  return argv[0] === "serve" ? argv.slice(1) : argv;
}

export function claudeApiKeyFromEnv(env: Env): string | undefined {
  return cleanValue(env[ENV_KEYS.claudeApiKey]) ?? cleanValue(env.ANTHROPIC_API_KEY);
}

export function effectiveTelegramInput(overrides: ConfigOverrides): TelegramConfigInput {
  const local = overrides.integrations?.telegram ?? {};
  return {
    telegramAllowedChatIds: local.telegramAllowedChatIds ?? local.allowedChatIds ?? overrides.telegramAllowedChatIds,
    telegramAllowedUserIds: local.telegramAllowedUserIds ?? local.allowedUserIds ?? overrides.telegramAllowedUserIds,
    telegramBotToken: local.telegramBotToken ?? local.botToken ?? overrides.telegramBotToken,
    telegramBotTokenRef: local.telegramBotTokenRef ?? local.botTokenRef ?? overrides.telegramBotTokenRef,
    telegramDefaultChatId: local.telegramDefaultChatId ?? local.defaultChatId ?? overrides.telegramDefaultChatId,
    telegramEnabled: local.telegramEnabled ?? local.enabled ?? overrides.telegramEnabled,
    telegramGetMeCacheTtlSeconds: local.telegramGetMeCacheTtlSeconds ?? local.getMeCacheTtlSeconds ?? overrides.telegramGetMeCacheTtlSeconds,
    telegramPollTimeoutSeconds: local.telegramPollTimeoutSeconds ?? local.pollTimeoutSeconds ?? overrides.telegramPollTimeoutSeconds,
    telegramProjectMappings: local.telegramProjectMappings ?? local.projectMappings ?? overrides.telegramProjectMappings
  };
}

export function buildCliConnectorConfig(overrides: ConfigOverrides): CliConnectorConfig {
  const configured = overrides.cliConnectors?.manifestDirs ?? overrides.cliConnectorDirs;
  return { manifestDirs: parsePathList(configured) };
}

export function parsePathList(value: string | string[] | undefined): string[] {
  const parts = Array.isArray(value) ? value : String(value ?? "").split(new RegExp(`[,${escapeRegExp(delimiter)}]`));
  return [...new Set(parts.map((item) => item.trim()).filter(Boolean))];
}

export function effectiveFeishuInput(overrides: ConfigOverrides): FeishuConfigInput {
  const local = overrides.integrations?.feishu ?? {};
  return {
    feishuAllowedChatIds: local.feishuAllowedChatIds ?? local.allowedChatIds ?? overrides.feishuAllowedChatIds,
    feishuAllowedUserIds: local.feishuAllowedUserIds ?? local.allowedUserIds ?? overrides.feishuAllowedUserIds,
    feishuAppId: local.feishuAppId ?? local.appId ?? overrides.feishuAppId,
    feishuAppSecret: local.feishuAppSecret ?? local.appSecret ?? overrides.feishuAppSecret,
    feishuDefaultChatId: local.feishuDefaultChatId ?? local.defaultChatId ?? overrides.feishuDefaultChatId,
    feishuDefaultUserId: local.feishuDefaultUserId ?? local.defaultUserId ?? overrides.feishuDefaultUserId,
    feishuEncryptKey: local.feishuEncryptKey ?? local.encryptKey ?? overrides.feishuEncryptKey,
    feishuProjectMappings: local.feishuProjectMappings ?? local.projectMappings ?? overrides.feishuProjectMappings,
    feishuReceiveMode: local.feishuReceiveMode ?? local.receiveMode ?? overrides.feishuReceiveMode,
    feishuVerificationToken: local.feishuVerificationToken ?? local.verificationToken ?? overrides.feishuVerificationToken
  };
}

export function effectiveGitHubInput(overrides: ConfigOverrides): GitHubConnectorConfigInput {
  const local = overrides.integrations?.github ?? {};
  return {
    issueSync: local.issueSync,
    apiBaseUrl: local.apiBaseUrl ?? local.GITHUB_API_URL ?? overrides.githubApiUrl,
    gitBaseUrl: local.gitBaseUrl ?? local.webBaseUrl ?? local.GITHUB_SERVER_URL ?? overrides.githubServerUrl,
    graphqlBaseUrl: local.graphqlBaseUrl ?? local.GITHUB_GRAPHQL_URL ?? overrides.githubGraphqlUrl,
    token: local.token ?? local.GITHUB_TOKEN ?? overrides.githubToken,
    tokenRef: local.tokenRef ?? local.GITHUB_TOKEN_REF ?? overrides.githubTokenRef,
    webBaseUrl: local.webBaseUrl ?? local.GITHUB_SERVER_URL ?? overrides.githubServerUrl
  };
}

export function effectiveGitLabInput(overrides: ConfigOverrides): GitLabConnectorConfigInput {
  const local = overrides.integrations?.gitlab ?? {};
  return {
    apiBaseUrl: local.apiBaseUrl ?? local.GITLAB_API_URL ?? overrides.gitlabApiUrl,
    gitBaseUrl: local.gitBaseUrl ?? local.webBaseUrl ?? local.GITLAB_SERVER_URL ?? overrides.gitlabServerUrl,
    token: local.token ?? local.GITLAB_TOKEN ?? overrides.gitlabToken,
    tokenRef: local.tokenRef ?? local.GITLAB_TOKEN_REF ?? overrides.gitlabTokenRef,
    webBaseUrl: local.webBaseUrl ?? local.GITLAB_SERVER_URL ?? overrides.gitlabServerUrl
  };
}

export const DEFAULT_CLAUDE_COMMAND = "claude";

export function buildClaudeRuntimeConfig(overrides: ProviderRuntimeOverrides): ProviderRuntimeConfig {
  const legacyEnv = parseEnvOverrides(cleanValue(overrides.claudeEnv) ?? "");
  const apiPath = normalizeClaudeApiPath(overrides.claudeApiPath);
  const configuredBase = cleanValue(overrides.claudeApiBaseUrl) ?? cleanValue(legacyEnv.ANTHROPIC_BASE_URL) ?? "";
  const apiBaseUrl = joinClaudeApiBase(configuredBase, apiPath);
  const apiKey = cleanValue(overrides.claudeApiKey)
    ?? readSecretFile(overrides.claudeApiKeyFile)
    ?? cleanValue(legacyEnv.ANTHROPIC_API_KEY)
    ?? "";
  const authToken = cleanValue(overrides.claudeAuthToken) ?? cleanValue(legacyEnv.ANTHROPIC_AUTH_TOKEN) ?? "";
  const oauthToken = cleanValue(overrides.claudeOauthToken) ?? cleanValue(legacyEnv.CLAUDE_CODE_OAUTH_TOKEN) ?? "";
  const platformConfigDir = cleanValue(overrides.claudePlatformConfigDir) ?? cleanValue(legacyEnv.ANTHROPIC_CONFIG_DIR) ?? "";
  const platformProfile = normalizeClaudePlatformProfile(
    cleanValue(overrides.claudePlatformProfile) ?? cleanValue(legacyEnv.ANTHROPIC_PROFILE) ?? ""
  );
  const environmentAuthConfigured = Boolean(apiKey || authToken || oauthToken);
  const mode = normalizeClaudeProviderMode(overrides.claudeMode);
  const authMode = normalizeClaudeAuthMode(overrides.claudeAuthMode, mode, environmentAuthConfigured);
  if (authMode !== "environment") {
    delete legacyEnv.ANTHROPIC_API_KEY;
    delete legacyEnv.ANTHROPIC_AUTH_TOKEN;
    delete legacyEnv.CLAUDE_CODE_OAUTH_TOKEN;
  }
  const env = {
    ...legacyEnv,
    ...(apiBaseUrl === "" ? {} : { ANTHROPIC_BASE_URL: apiBaseUrl }),
    ...(authMode === "environment" && apiKey ? { ANTHROPIC_API_KEY: apiKey } : {}),
    ...(authMode === "environment" && authToken ? { ANTHROPIC_AUTH_TOKEN: authToken } : {}),
    ...(authMode === "environment" && oauthToken ? { CLAUDE_CODE_OAUTH_TOKEN: oauthToken } : {}),
    ...(authMode === "platform-profile" && platformConfigDir ? { ANTHROPIC_CONFIG_DIR: platformConfigDir } : {}),
    ...(authMode === "platform-profile" && platformProfile ? { ANTHROPIC_PROFILE: platformProfile } : {})
  };
  for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"] as const) {
    if (env[key]) registerSecretForRedaction(env[key]);
  }
  return {
    ...buildProviderRuntimeConfig({
      command: overrides.claudeCommand,
      cwd: overrides.claudeCwd,
      defaultCommand: DEFAULT_CLAUDE_COMMAND,
      env: "",
      timeoutMs: overrides.claudeTimeoutMs
    }),
    apiBaseUrl,
    apiPath,
    authMode,
    enabled: parseBoolean(overrides.claudeEnabled, true),
    env,
    mode,
    model: cleanValue(overrides.claudeModel) ?? "",
    platformConfigDir,
    platformProfile
  };
}

export function readSecretFile(pathValue: string | undefined): string | undefined {
  const path = cleanValue(pathValue);
  if (!path) return undefined;
  try {
    return cleanValue(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

export function normalizeClaudeProviderMode(value: string | undefined): "sdk" | "cli-fallback" | "herdr" {
  const configured = cleanValue(value)?.toLowerCase();
  const mode = configured ?? "sdk";
  if (mode === "sdk" || mode === "cli-fallback" || mode === "herdr") return mode;
  throw new Error(`XUANWU_CLAUDE_MODE must be sdk, cli-fallback or herdr, received ${mode}`);
}

export function normalizeClaudeAuthMode(
  value: string | undefined,
  providerMode: "sdk" | "cli-fallback" | "herdr",
  environmentAuthConfigured: boolean
): "environment" | "local-cli" | "platform-profile" {
  // herdr 只复用本机 Claude CLI 登录：选择该模式即使用 local-cli，不要求另配认证变量。
  if (providerMode === "herdr") return "local-cli";
  const configured = cleanValue(value)?.toLowerCase();
  const mode = configured ?? (!environmentAuthConfigured ? "local-cli" : "environment");
  if (mode !== "environment" && mode !== "local-cli" && mode !== "platform-profile") {
    throw new Error(`XUANWU_CLAUDE_AUTH_MODE must be environment, local-cli, or platform-profile, received ${mode}`);
  }
  if (providerMode === "cli-fallback" && mode === "platform-profile") {
    throw new Error("XUANWU_CLAUDE_AUTH_MODE=platform-profile requires XUANWU_CLAUDE_MODE=sdk");
  }
  return mode;
}

export function normalizeClaudePlatformProfile(value: string): string {
  const profile = value.trim();
  if (profile === "") return "";
  if (profile === "." || profile === ".." || !/^[A-Za-z0-9_.-]+$/.test(profile)) {
    throw new Error("XUANWU_CLAUDE_PLATFORM_PROFILE must contain only letters, digits, dot, underscore, or hyphen");
  }
  return profile;
}

export function normalizeClaudeApiPath(value: string | undefined): string {
  const path = cleanValue(value) ?? "";
  if (path === "" || path === "/") return "";
  return `/${path.replace(/^\/+|\/+$/g, "")}`;
}

export function joinClaudeApiBase(baseValue: string, path: string): string {
  const base = baseValue.trim().replace(/\/+$/, "");
  if (base === "") return "";
  try {
    const parsed = new URL(base);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("unsupported protocol");
  } catch {
    throw new Error("XUANWU_CLAUDE_API_BASE_URL must be an http(s) URL");
  }
  return `${base}${path}`;
}

export const DEFAULT_PI_COMMAND = "pi";

export const DEFAULT_QODER_COMMAND = "qodercli";

export const DEFAULT_ANTIGRAVITY_COMMAND = "agy";

export function buildCodexServerConfig(overrides: ProviderRuntimeOverrides): CodexServerConfig {
  const mode = normalizeCodexServerMode(overrides.codexServerMode);
  const cliCommand = normalizeCodexCommand(cleanValue(overrides.codexCommand) ?? defaultCodexCliCommand());
  const appCommand = normalizeCodexCommand(cleanValue(overrides.codexAppCommand) ?? defaultCodexAppCommand());
  return {
    appCommand,
    appEnv: mode === "app" ? defaultCodexAppEnv(appCommand) : {},
    cliCommand,
    mode
  };
}

export function buildCodexRuntimeConfig(
  overrides: ProviderRuntimeOverrides,
  server = buildCodexServerConfig(overrides)
): ProviderRuntimeConfig {
  const providerEnv = parseEnvOverrides(cleanValue(overrides.codexEnv) ?? "");
  const command = server.mode === "app" ? server.appCommand : server.cliCommand;
  const config = buildProviderRuntimeConfig({
    command,
    cwd: overrides.codexCwd,
    defaultCommand: server.cliCommand,
    env: "",
    timeoutMs: overrides.codexTimeoutMs
  });
  return {
    ...config,
    command: normalizeCodexCommand(config.command),
    enabled: parseBoolean(overrides.codexEnabled, true),
    env: server.mode === "app" ? { ...server.appEnv, ...providerEnv } : providerEnv
  };
}

export function buildPiRuntimeConfig(overrides: ProviderRuntimeOverrides): ProviderRuntimeConfig {
  return {
    ...buildProviderRuntimeConfig({
      command: overrides.piCommand,
      cwd: overrides.piCwd,
      defaultCommand: DEFAULT_PI_COMMAND,
      env: overrides.piEnv,
      timeoutMs: overrides.piTimeoutMs
    }),
    enabled: parseBoolean(overrides.piEnabled, true)
  };
}

export function buildQoderRuntimeConfig(overrides: ProviderRuntimeOverrides): ProviderRuntimeConfig {
  const authMode = normalizeQoderAuthMode(overrides.qoderAuthMode);
  const credentialRef = cleanValue(overrides.qoderCredentialRef) ?? "";
  const credential = cleanValue(overrides.qoderCredential) ?? "";
  const pat = cleanValue(overrides.qoderPat) ?? "";
  if (pat) registerSecretForRedaction(pat);
  if (credential) registerSecretForRedaction(credential);
  return {
    ...buildProviderRuntimeConfig({
      command: overrides.qoderCommand,
      cwd: undefined,
      defaultCommand: DEFAULT_QODER_COMMAND,
      env: "",
      timeoutMs: overrides.qoderTimeoutMs
    }),
    authMode,
    configDir: cleanValue(overrides.qoderConfigDir) ?? "",
    credential,
    credentialRef,
    enabled: parseBoolean(overrides.qoderEnabled, true),
    env: authMode === "pat-env" && pat ? { QODER_PERSONAL_ACCESS_TOKEN: pat } : {},
    mode: "sdk",
    model: cleanValue(overrides.qoderModel) ?? ""
  };
}

export function buildAntigravityRuntimeConfig(overrides: ProviderRuntimeOverrides): ProviderRuntimeConfig {
  return {
    ...buildProviderRuntimeConfig({
      command: overrides.antigravityCommand,
      cwd: undefined,
      defaultCommand: DEFAULT_ANTIGRAVITY_COMMAND,
      env: "",
      timeoutMs: overrides.antigravityTimeoutMs
    }),
    authMode: "local-cli",
    configDir: cleanValue(overrides.antigravityConfigDir) ?? "",
    enabled: parseBoolean(overrides.antigravityEnabled, true),
    mode: "acp",
    model: cleanValue(overrides.antigravityModel) ?? ""
  };
}

export function normalizeQoderAuthMode(value: string | undefined): QoderAuthMode {
  const mode = cleanValue(value)?.toLowerCase() ?? "local-cli";
  if (mode === "pat-env" || mode === "pat-secret-ref" || mode === "service-account-secret-ref" || mode === "local-cli") {
    return mode;
  }
  throw new Error(
    "XUANWU_QODER_AUTH_MODE must be pat-env, pat-secret-ref, service-account-secret-ref, or local-cli"
  );
}

export function normalizeCodexCommand(command: string): string {
  const parts = splitCommand(command);
  return parts.includes("app-server") ? command : `${command} app-server --listen stdio://`;
}

export function splitCommand(command: string): string[] {
  return command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map(unquoteArg) ?? [];
}

export function unquoteArg(value: string): string {
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}
