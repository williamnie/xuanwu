import type { ExecutorProviderId } from "../providers/types.ts";
import { type GitLabConnectorConfig, type GitLabConnectorConfigInput, buildGitLabConnectorConfig } from "../integrations/gitlab/config.ts";
import { type GitHubConnectorConfig, type GitHubConnectorConfigInput, buildGitHubConnectorConfig } from "../integrations/github/config.ts";
import type { TelegramConfigInput, TelegramConnectorConfig, TelegramConnectorOverrides } from "../integrations/telegram/telegramTypes.ts";
import { type FeishuConfigInput, type FeishuConnectorConfig, type FeishuConnectorOverrides, buildFeishuConnectorConfig } from "../integrations/feishu/feishu.ts";
import type { CodexServerMode } from "./codexServer.ts";
import { buildClaudeRuntimeConfig, buildCliConnectorConfig, effectiveFeishuInput, effectiveTelegramInput, effectiveGitHubInput, effectiveGitLabInput, buildCodexServerConfig, buildCodexRuntimeConfig, buildPiRuntimeConfig, buildQoderRuntimeConfig, buildAntigravityRuntimeConfig, readEnvOverrides, parseCliOverrides, stripCommand } from "./envSources.ts";
import { createSecretService, resolveSecretLocator } from "../security/secrets/service.ts";
import { resolveLocalSettingsSecretRefs } from "../security/secrets/configRefs.ts";
import { buildTelegramConnectorConfig } from "../integrations/telegram/telegramConfig.ts";
import { readLocalSettingsSync } from "./localSettings.ts";
import { DEFAULT_ADDR, buildRunnerPaths } from "./paths.ts";
export { buildCodexRuntimeConfig, buildCodexServerConfig } from "./envSources.ts";

export const ENV_KEYS = {
  addr: "XUANWU_ADDR",
  agenticAddr: "XUANWU_AGENTIC_ADDR",
  stateDir: "XUANWU_STATE_DIR",
  dbPath: "XUANWU_DB",
  authToken: "XUANWU_AUTH_TOKEN",
  authTokenFile: "XUANWU_AUTH_TOKEN_FILE",
  codexSessionsDir: "XUANWU_CODEX_SESSIONS_DIR",
  webDir: "XUANWU_WEB_DIR",
  codexServerMode: "XUANWU_CODEX_SERVER_MODE",
  codexCommand: "XUANWU_CODEX_CMD",
  codexAppCommand: "XUANWU_CODEX_APP_CMD",
  codexCwd: "XUANWU_CODEX_CWD",
  codexEnv: "XUANWU_CODEX_ENV",
  codexEnabled: "XUANWU_CODEX_ENABLED",
  codexTimeoutMs: "XUANWU_CODEX_TIMEOUT_MS",
  runnerMaxParallelProjects: "XUANWU_MAX_PARALLEL_PROJECTS",
  cliConnectorDirs: "XUANWU_CLI_CONNECTOR_DIRS",
  claudeCommand: "XUANWU_CLAUDE_CMD",
  claudeCwd: "XUANWU_CLAUDE_CWD",
  claudeEnv: "XUANWU_CLAUDE_ENV",
  claudeEnabled: "XUANWU_CLAUDE_ENABLED",
  claudeMode: "XUANWU_CLAUDE_MODE",
  claudeAuthMode: "XUANWU_CLAUDE_AUTH_MODE",
  claudeApiBaseUrl: "XUANWU_CLAUDE_API_BASE_URL",
  claudeApiPath: "XUANWU_CLAUDE_API_PATH",
  claudeApiKey: "XUANWU_CLAUDE_API_KEY",
  claudeApiKeyFile: "XUANWU_CLAUDE_API_KEY_FILE",
  claudePlatformConfigDir: "XUANWU_CLAUDE_PLATFORM_CONFIG_DIR",
  claudePlatformProfile: "XUANWU_CLAUDE_PLATFORM_PROFILE",
  claudeModel: "XUANWU_CLAUDE_MODEL",
  claudeTimeoutMs: "XUANWU_CLAUDE_TIMEOUT_MS",
  piCommand: "XUANWU_PI_CMD",
  piCwd: "XUANWU_PI_CWD",
  piEnabled: "XUANWU_PI_ENABLED",
  piEnv: "XUANWU_PI_ENV",
  piTimeoutMs: "XUANWU_PI_TIMEOUT_MS",
  antigravityCommand: "XUANWU_ANTIGRAVITY_CMD",
  antigravityConfigDir: "XUANWU_ANTIGRAVITY_APP_DATA_DIR",
  antigravityEnabled: "XUANWU_ANTIGRAVITY_ENABLED",
  antigravityModel: "XUANWU_ANTIGRAVITY_MODEL",
  antigravityTimeoutMs: "XUANWU_ANTIGRAVITY_TIMEOUT_MS",
  qoderCommand: "XUANWU_QODER_CMD",
  qoderConfigDir: "XUANWU_QODER_CONFIG_DIR",
  qoderAuthMode: "XUANWU_QODER_AUTH_MODE",
  qoderCredentialRef: "XUANWU_QODER_CREDENTIAL_REF",
  qoderEnabled: "XUANWU_QODER_ENABLED",
  qoderModel: "XUANWU_QODER_MODEL",
  qoderTimeoutMs: "XUANWU_QODER_TIMEOUT_MS",
  feishuAllowedChatIds: "FEISHU_ALLOWED_CHAT_IDS",
  feishuAllowedUserIds: "FEISHU_ALLOWED_USER_IDS",
  feishuAppId: "FEISHU_APP_ID",
  feishuAppSecret: "FEISHU_APP_SECRET",
  feishuDefaultChatId: "FEISHU_DEFAULT_CHAT_ID",
  feishuDefaultUserId: "FEISHU_DEFAULT_USER_ID",
  feishuEncryptKey: "FEISHU_ENCRYPT_KEY",
  feishuProjectMappings: "FEISHU_PROJECT_MAPPINGS",
  feishuReceiveMode: "FEISHU_RECEIVE_MODE",
  feishuVerificationToken: "FEISHU_VERIFICATION_TOKEN",
  telegramAllowedChatIds: "TELEGRAM_ALLOWED_CHAT_IDS",
  telegramAllowedUserIds: "TELEGRAM_ALLOWED_USER_IDS",
  telegramBotToken: "TELEGRAM_BOT_TOKEN",
  telegramBotTokenRef: "TELEGRAM_BOT_TOKEN_REF",
  telegramDefaultChatId: "TELEGRAM_DEFAULT_CHAT_ID",
  telegramEnabled: "TELEGRAM_ENABLED",
  telegramGetMeCacheTtlSeconds: "TELEGRAM_GET_ME_CACHE_TTL_SECONDS",
  telegramPollTimeoutSeconds: "TELEGRAM_POLL_TIMEOUT_SECONDS",
  telegramProjectMappings: "TELEGRAM_PROJECT_MAPPINGS",
  githubApiUrl: "GITHUB_API_URL",
  githubGraphqlUrl: "GITHUB_GRAPHQL_URL",
  githubServerUrl: "GITHUB_SERVER_URL",
  githubToken: "GITHUB_TOKEN",
  githubTokenRef: "GITHUB_TOKEN_REF",
  gitlabApiUrl: "GITLAB_API_URL",
  gitlabServerUrl: "GITLAB_SERVER_URL",
  gitlabToken: "GITLAB_TOKEN",
  gitlabTokenRef: "GITLAB_TOKEN_REF"
} as const;

export type Env = Record<string, string | undefined>;

export type ConfigOverrides =
  Omit<Partial<RunnerConfig>, "cliConnectors" | "integrations" | "runner"> &
  ProviderRuntimeOverrides &
  FeishuConnectorOverrides & TelegramConnectorOverrides & {
  cliConnectorDirs?: string | string[];
  cliConnectors?: { manifestDirs?: string | string[] };
  githubApiUrl?: string;
  githubGraphqlUrl?: string;
  githubServerUrl?: string;
  githubToken?: string;
  githubTokenRef?: string;
  gitlabApiUrl?: string;
  gitlabServerUrl?: string;
  gitlabToken?: string;
  gitlabTokenRef?: string;
  integrations?: {
    feishu?: FeishuConfigInput;
    telegram?: TelegramConfigInput;
    github?: GitHubConnectorConfigInput;
    gitlab?: GitLabConnectorConfigInput;
  };
  runner?: { maxParallelProjects?: unknown };
  runnerMaxParallelProjects?: number | string;
};

export type ConfigKey = keyof typeof ENV_KEYS;

export type ProviderRuntimeConfig = {
  apiBaseUrl?: string;
  apiPath?: string;
  authMode?: "environment" | "local-cli" | "platform-profile" | QoderAuthMode;
  command: string;
  cwd: string;
  enabled?: boolean;
  env: Record<string, string>;
  mode?: "sdk" | "cli-fallback" | "herdr" | "acp";
  model?: string;
  platformConfigDir?: string;
  platformProfile?: string;
  timeoutMs: number;
  /** Resolved only in memory; never persisted or projected by status APIs. */
  credential?: string;
  credentialRef?: string;
  configDir?: string;
};

export type QoderAuthMode = "pat-env" | "pat-secret-ref" | "service-account-secret-ref" | "local-cli";

export type CodexServerConfig = {
  appCommand: string;
  appEnv: Record<string, string>;
  cliCommand: string;
  mode: CodexServerMode;
};

export type RunnerConcurrencyConfig = {
  maxParallelProjects: number;
};

export type CliConnectorConfig = {
  manifestDirs: string[];
};

export type RunnerConfig = {
  addr: string;
  agenticAddr: string;
  stateDir: string;
  dbPath: string;
  authToken: string;
  authTokenFile: string;
  codexSessionsDir: string;
  webDir: string;
  cliConnectors: CliConnectorConfig;
  codexServer: CodexServerConfig;
  providers: Partial<Record<ExecutorProviderId, ProviderRuntimeConfig>>;
  runner: RunnerConcurrencyConfig;
  integrations: {
    feishu: FeishuConnectorConfig;
    telegram: TelegramConnectorConfig;
    github: GitHubConnectorConfig;
    gitlab: GitLabConnectorConfig;
  };
};

export type ProviderRuntimeOverrides = {
  claudeApiBaseUrl?: string;
  claudeApiKey?: string;
  claudeApiKeyFile?: string;
  claudeApiPath?: string;
  claudeAuthMode?: string;
  claudeAuthToken?: string;
  claudeCommand?: string;
  claudeCwd?: string;
  claudeEnv?: string;
  claudeEnabled?: boolean | string;
  claudeMode?: string;
  claudeModel?: string;
  claudeOauthToken?: string;
  claudePlatformConfigDir?: string;
  claudePlatformProfile?: string;
  claudeTimeoutMs?: number | string;
  codexAppCommand?: string;
  codexCommand?: string;
  codexCwd?: string;
  codexEnv?: string;
  codexEnabled?: boolean | string;
  codexServerMode?: string;
  codexSessionsDir?: string;
  codexTimeoutMs?: number | string;
  piCommand?: string;
  piCwd?: string;
  piEnabled?: boolean | string;
  piEnv?: string;
  piTimeoutMs?: number | string;
  antigravityCommand?: string;
  antigravityConfigDir?: string;
  antigravityEnabled?: boolean | string;
  antigravityModel?: string;
  antigravityTimeoutMs?: number | string;
  qoderAuthMode?: string;
  qoderCommand?: string;
  qoderConfigDir?: string;
  qoderCredential?: string;
  qoderCredentialRef?: string;
  qoderEnabled?: boolean | string;
  qoderModel?: string;
  qoderPat?: string;
  qoderTimeoutMs?: number | string;
};

export function cleanValue(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === "" ? undefined : trimmed;
}

export const DEFAULT_PROVIDER_TIMEOUT_MS = 30 * 60 * 1000;

export function buildProviderRuntimeConfig(input: {
  command?: string;
  cwd?: string;
  defaultCommand: string;
  env?: string;
  timeoutMs?: number | string;
}): ProviderRuntimeConfig {
  return {
    command: cleanValue(input.command) ?? input.defaultCommand,
    cwd: cleanValue(input.cwd) ?? "",
    env: parseEnvOverrides(cleanValue(input.env) ?? ""),
    timeoutMs: parsePositiveInteger(input.timeoutMs, DEFAULT_PROVIDER_TIMEOUT_MS)
  };
}

export function parseEnvOverrides(value: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const item of value.split(",")) {
    const separator = item.indexOf("=");
    if (separator <= 0) continue;
    const key = item.slice(0, separator).trim();
    if (key === "") continue;
    env[key] = item.slice(separator + 1).trim();
  }
  return env;
}

export function parsePositiveInteger(value: number | string | undefined, fallback: number): number {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  const text = cleanValue(typeof value === "string" ? value : undefined);
  if (text === undefined) return fallback;
  const parsed = Number(text);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function parseBoolean(value: boolean | string | undefined, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  const text = cleanValue(value)?.toLowerCase();
  if (text === undefined) return fallback;
  if (["1", "true", "yes", "on"].includes(text)) return true;
  if (["0", "false", "no", "off"].includes(text)) return false;
  return fallback;
}

export const DEFAULT_MAX_PARALLEL_PROJECTS = 1;

export const MAX_PARALLEL_PROJECTS_LIMIT = 8;

export function buildRunnerConcurrencyConfig(input: { maxParallelProjects?: unknown } = {}): RunnerConcurrencyConfig {
  return {
    maxParallelProjects: normalizeMaxParallelProjects(input.maxParallelProjects, DEFAULT_MAX_PARALLEL_PROJECTS)
  };
}

export function normalizeMaxParallelProjects(value: unknown, fallback: number): number {
  const parsed = parsePositiveIntegerValue(value);
  if (parsed === undefined) return fallback;
  return Math.min(parsed, MAX_PARALLEL_PROJECTS_LIMIT);
}

export function parsePositiveIntegerValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  const text = cleanValue(typeof value === "string" ? value : undefined);
  if (text === undefined) return undefined;
  const parsed = Number(text);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function loadConfig(argv = Bun.argv.slice(2), env: Env = Bun.env): RunnerConfig {
  const envOverrides = readEnvOverrides(env);
  const cliOverrides = parseCliOverrides(stripCommand(argv));
  const baseOverrides = { ...envOverrides, ...cliOverrides };
  const stateDir = buildRunnerPaths(baseOverrides).stateDir;
  const secretService = createSecretService({ stateDir });
  const localOverrides = resolveLocalSettingsSecretRefs(
    readLocalSettingsSync(stateDir),
    secretService,
    env
  );
  const localCodex = localOverrides.providers?.codex ?? {};
  const localClaude = localOverrides.providers?.claude ?? {};
  const localPi = localOverrides.providers?.["pi-coding-agent"] ?? {};
  const localQoder = localOverrides.providers?.qoder ?? {};
  const localAntigravity = localOverrides.providers?.antigravity ?? {};
  const qoderAuthMode = localQoder.authMode ?? baseOverrides.qoderAuthMode;
  const qoderCredentialRef = localQoder.credentialRef ?? baseOverrides.qoderCredentialRef;
  const qoderCredential = localQoder.credential ?? (
    isQoderSecretRefMode(qoderAuthMode) && qoderCredentialRef
      ? resolveQoderCredential(secretService, qoderCredentialRef, env)
      : undefined
  );
  return buildConfig({
    ...baseOverrides,
    codexServerMode: localCodex.serverMode ?? baseOverrides.codexServerMode,
    codexCommand: localCodex.cliCommand ?? baseOverrides.codexCommand,
    codexAppCommand: localCodex.appCommand ?? baseOverrides.codexAppCommand,
    codexEnabled: localCodex.enabled ?? baseOverrides.codexEnabled,
    claudeEnabled: localClaude.enabled ?? baseOverrides.claudeEnabled,
    claudeMode: localClaude.mode ?? baseOverrides.claudeMode,
    piCommand: localPi.command ?? baseOverrides.piCommand,
    piCwd: localPi.cwd ?? baseOverrides.piCwd,
    piEnabled: localPi.enabled ?? baseOverrides.piEnabled,
    piTimeoutMs: localPi.timeoutMs ?? baseOverrides.piTimeoutMs,
    antigravityCommand: localAntigravity.command ?? baseOverrides.antigravityCommand,
    antigravityConfigDir: localAntigravity.appDataDir ?? baseOverrides.antigravityConfigDir,
    antigravityEnabled: localAntigravity.enabled ?? baseOverrides.antigravityEnabled,
    antigravityModel: localAntigravity.model ?? baseOverrides.antigravityModel,
    antigravityTimeoutMs: localAntigravity.timeoutMs ?? baseOverrides.antigravityTimeoutMs,
    qoderCommand: localQoder.command ?? baseOverrides.qoderCommand,
    qoderConfigDir: localQoder.configDir ?? baseOverrides.qoderConfigDir,
    qoderAuthMode,
    qoderCredential,
    qoderCredentialRef,
    qoderEnabled: localQoder.enabled ?? baseOverrides.qoderEnabled,
    qoderModel: localQoder.model ?? baseOverrides.qoderModel,
    qoderTimeoutMs: localQoder.timeoutMs ?? baseOverrides.qoderTimeoutMs,
    runner: { maxParallelProjects: localOverrides.runner?.maxParallelProjects ?? baseOverrides.runnerMaxParallelProjects },
    integrations: {
      feishu: localOverrides.integrations?.feishu ?? {},
      telegram: localOverrides.integrations?.telegram ?? {},
      github: localOverrides.integrations?.github ?? {},
      gitlab: localOverrides.integrations?.gitlab ?? {}
    }
  });
}

export function isQoderSecretRefMode(value: string | undefined): boolean {
  return value === "pat-secret-ref" || value === "service-account-secret-ref";
}

export function resolveQoderCredential(
  secrets: ReturnType<typeof createSecretService>,
  ref: string,
  env: Env
): string {
  try {
    return resolveSecretLocator(secrets, ref, env);
  } catch {
    return "";
  }
}

export function buildConfig(overrides: ConfigOverrides = {}): RunnerConfig {
  const paths = buildRunnerPaths(overrides);
  const codexServer = buildCodexServerConfig(overrides);
  return {
    addr: cleanValue(overrides.addr) ?? DEFAULT_ADDR,
    agenticAddr: cleanValue(overrides.agenticAddr) ?? "127.0.0.1:3010",
    authToken: cleanValue(overrides.authToken) ?? "",
    codexSessionsDir: cleanValue(overrides.codexSessionsDir) ?? defaultCodexSessionsDir(),
    webDir: cleanValue(overrides.webDir) ?? "",
    ...paths,
    codexServer,
    cliConnectors: buildCliConnectorConfig(overrides),
    providers: {
      codex: buildCodexRuntimeConfig(overrides, codexServer),
      claude: buildClaudeRuntimeConfig(overrides),
      "pi-coding-agent": buildPiRuntimeConfig(overrides),
      qoder: buildQoderRuntimeConfig(overrides),
      antigravity: buildAntigravityRuntimeConfig(overrides)
    },
    runner: buildRunnerConcurrencyConfig(overrides.runner ?? {
      maxParallelProjects: overrides.runnerMaxParallelProjects
    }),
    integrations: {
      feishu: buildFeishuConnectorConfig(effectiveFeishuInput(overrides)),
      telegram: buildTelegramConnectorConfig(effectiveTelegramInput(overrides)),
      github: buildGitHubConnectorConfig(effectiveGitHubInput(overrides)),
      gitlab: buildGitLabConnectorConfig(effectiveGitLabInput(overrides))
    }
  };
}

export function defaultCodexSessionsDir(): string {
  const home = cleanValue(Bun.env.HOME);
  return home ? `${home}/.codex/sessions` : "";
}
