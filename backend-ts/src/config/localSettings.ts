import { readFileSync } from "node:fs";
import { mkdir, readFile, writeFile, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { cleanString, objectValue } from "../util/values.ts";

import type { WebSearchSettings } from "../pi/tools/webSearch/client.ts";
import { bt } from "../i18n/text.ts";

const LOCAL_SETTINGS_FILENAME = "runner-settings.local.json";

type PiLocalSettings = {
  command?: string;
  cwd?: string;
  enabled?: boolean;
  timeoutMs?: number;
};

type QoderLocalSettings = {
  authMode?: "pat-env" | "pat-secret-ref" | "service-account-secret-ref" | "local-cli";
  command?: string;
  configDir?: string;
  /** Resolved in-memory by SecretService; normalization never persists this field. */
  credential?: string;
  credentialRef?: string;
  enabled?: boolean;
  model?: string;
  timeoutMs?: number;
};

type AntigravityLocalSettings = {
  /** agy --app-data-dir：相对 ~/.gemini 的目录名或绝对路径。 */
  appDataDir?: string;
  command?: string;
  enabled?: boolean;
  model?: string;
  timeoutMs?: number;
};

export type VoiceLocalSettings = {
  asrBaseUrl?: string;
  asrApiKeyRef?: string;
  asrModel?: string;
  ttsBaseUrl?: string;
  ttsApiKeyRef?: string;
  ttsModel?: string;
  ttsVoice?: string;
  autoSpeak?: boolean;
};

export type RunnerLocalSettings = {
  optionalSkills?: Record<string, Record<string, unknown>>;
  integrations?: {
    feishu?: Record<string, unknown>;
    github?: Record<string, unknown>;
    gitlab?: Record<string, unknown>;
    telegram?: Record<string, unknown>;
    webSearch?: WebSearchSettings;
    voice?: VoiceLocalSettings;
  };
  providers?: {
    codex?: {
      appCommand?: string;
      cliCommand?: string;
      enabled?: boolean;
      serverMode?: "cli" | "app";
    };
    /** mode 由设置页写入；herdr 时加载配置会强制本地 CLI 登录。 */
    claude?: { enabled?: boolean; mode?: "sdk" | "cli-fallback" | "herdr" };
    "pi-coding-agent"?: PiLocalSettings;
    qoder?: QoderLocalSettings;
    antigravity?: AntigravityLocalSettings;
    /** 早期 feature/provider 工作树兼容读取；规范化后只输出 pi-coding-agent。 */
    pi?: PiLocalSettings;
  };
  runner?: { maxParallelProjects?: number; sessionContinuationRoots?: string[] };
};

export function localSettingsPath(stateDir: string): string {
  return join(stateDir, LOCAL_SETTINGS_FILENAME);
}

export function readLocalSettingsSync(stateDir: string): RunnerLocalSettings {
  try {
    return normalizeLocalSettings(JSON.parse(readFileSync(localSettingsPath(stateDir), "utf8")));
  } catch (error) {
    if (isMissingFileError(error) || error instanceof SyntaxError) return {};
    throw error;
  }
}

export async function readLocalSettingsFile(path: string): Promise<RunnerLocalSettings> {
  try {
    return normalizeLocalSettings(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if (isMissingFileError(error)) return {};
    if (error instanceof SyntaxError) throw new Error(bt("b.config.localSettings.1"));
    throw error;
  }
}

async function writeLocalSettingsFile(path: string, value: RunnerLocalSettings): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}

const settingsUpdates = new Map<string, Promise<unknown>>();

export async function updateLocalSettingsFile(
  path: string,
  update: (current: RunnerLocalSettings) => RunnerLocalSettings
): Promise<RunnerLocalSettings> {
  // 同一 Host 内串行读改写，避免不同设置页面互相覆盖；文件替换不暴露半份 JSON。
  const key = resolve(path);
  const operation = (settingsUpdates.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const current = await readLocalSettingsFile(path);
    const next = update(current);
    // 返回原对象表示仅在锁内检查或应用，不重复写入文件。
    if (next !== current) await writeLocalSettingsFile(path, next);
    return next;
  });
  settingsUpdates.set(key, operation);
  try { return await operation; }
  finally { if (settingsUpdates.get(key) === operation) settingsUpdates.delete(key); }
}

function normalizeLocalSettings(value: unknown): RunnerLocalSettings {
  const raw = objectValue(value);
  const integrations = objectValue(raw.integrations);
  const feishu = objectValue(integrations.feishu);
  const github = objectValue(integrations.github);
  const gitlab = objectValue(integrations.gitlab);
  const telegram = objectValue(integrations.telegram);
  const voice = normalizedVoiceSettings(integrations.voice);
  const normalizedIntegrations = {
    ...(integrations.webSearch ? { webSearch: integrations.webSearch as WebSearchSettings } : {}),
    ...(Object.keys(voice).length === 0 ? {} : { voice }),
    ...(Object.keys(feishu).length === 0 ? {} : { feishu }),
    ...(Object.keys(github).length === 0 ? {} : { github }),
    ...(Object.keys(gitlab).length === 0 ? {} : { gitlab }),
    ...(Object.keys(telegram).length === 0 ? {} : { telegram })
  };
  return {
    ...(Object.keys(objectValue(raw.optionalSkills)).length ? { optionalSkills: objectValue(raw.optionalSkills) as RunnerLocalSettings["optionalSkills"] } : {}),
    ...(Object.keys(normalizedIntegrations).length === 0 ? {} : { integrations: normalizedIntegrations }),
    ...normalizedProviderSettings(raw.providers),
    ...normalizedRunnerSettings(raw.runner)
  };
}

function normalizedRunnerSettings(value: unknown): Pick<RunnerLocalSettings, "runner"> {
  const raw = objectValue(value);
  const maxParallelProjects = Number(raw.maxParallelProjects);
  const parallel = Number.isInteger(maxParallelProjects) && maxParallelProjects > 0 ? { maxParallelProjects } : {};
  const roots = "sessionContinuationRoots" in raw ? { sessionContinuationRoots: Array.isArray(raw.sessionContinuationRoots) ? raw.sessionContinuationRoots.filter((root): root is string => typeof root === "string" && isAbsolute(root) && resolve(root) !== "/") : [] } : {};
  return Object.keys(parallel).length || Object.keys(roots).length ? { runner: { ...parallel, ...roots } } : {};
}

function normalizedProviderSettings(value: unknown): Pick<RunnerLocalSettings, "providers"> {
  const raw = objectValue(value);
  const codex = normalizedCodexSettings(raw.codex);
  const rawClaude = objectValue(raw.claude);
  const claudeMode = ["sdk", "cli-fallback", "herdr"].includes(String(rawClaude.mode)) ? rawClaude.mode as "sdk" | "cli-fallback" | "herdr" : undefined;
  const claude = { ...normalizedEnabledSettings(raw.claude), ...(claudeMode ? { mode: claudeMode } : {}) };
  const pi = normalizedPiSettings(raw["pi-coding-agent"] ?? raw.pi);
  const qoder = normalizedQoderSettings(raw.qoder);
  const antigravity = normalizedAntigravitySettings(raw.antigravity);
  return Object.keys(codex).length === 0 && Object.keys(claude).length === 0 &&
    Object.keys(pi).length === 0 && Object.keys(qoder).length === 0 && Object.keys(antigravity).length === 0 ? {} : {
    providers: {
      ...(Object.keys(codex).length === 0 ? {} : { codex }),
      ...(Object.keys(claude).length === 0 ? {} : { claude }),
      ...(Object.keys(pi).length === 0 ? {} : { "pi-coding-agent": pi }),
      ...(Object.keys(qoder).length === 0 ? {} : { qoder }),
      ...(Object.keys(antigravity).length === 0 ? {} : { antigravity })
    }
  };
}

function normalizedAntigravitySettings(value: unknown): AntigravityLocalSettings {
  const raw = objectValue(value);
  const appDataDir = cleanString(raw.appDataDir);
  const command = cleanString(raw.command);
  const model = cleanString(raw.model);
  const timeoutMs = Number(raw.timeoutMs);
  return {
    ...(appDataDir ? { appDataDir } : {}),
    ...(command ? { command } : {}),
    ...(typeof raw.enabled === "boolean" ? { enabled: raw.enabled } : {}),
    ...(model ? { model } : {}),
    ...(Number.isInteger(timeoutMs) && timeoutMs > 0 ? { timeoutMs } : {})
  };
}

function normalizedQoderSettings(value: unknown): QoderLocalSettings {
  const raw = objectValue(value);
  const authMode = typeof raw.authMode === "string" && [
    "pat-env", "pat-secret-ref", "service-account-secret-ref", "local-cli"
  ].includes(raw.authMode) ? raw.authMode as QoderLocalSettings["authMode"] : undefined;
  const command = cleanString(raw.command);
  const configDir = cleanString(raw.configDir);
  const credentialRef = cleanString(raw.credentialRef);
  const model = cleanString(raw.model);
  const timeoutMs = Number(raw.timeoutMs);
  return {
    ...(authMode ? { authMode } : {}),
    ...(command ? { command } : {}),
    ...(configDir ? { configDir } : {}),
    ...(credentialRef ? { credentialRef } : {}),
    ...(typeof raw.enabled === "boolean" ? { enabled: raw.enabled } : {}),
    ...(model ? { model } : {}),
    ...(Number.isInteger(timeoutMs) && timeoutMs > 0 ? { timeoutMs } : {})
  };
}

function normalizedCodexSettings(value: unknown): NonNullable<NonNullable<RunnerLocalSettings["providers"]>["codex"]> {
  const raw = objectValue(value);
  const serverMode = raw.serverMode === "app" ? "app" : raw.serverMode === "cli" ? "cli" : undefined;
  const cliCommand = cleanString(raw.cliCommand);
  const appCommand = cleanString(raw.appCommand);
  return {
    ...(serverMode ? { serverMode } : {}),
    ...(cliCommand ? { cliCommand } : {}),
    ...(appCommand ? { appCommand } : {}),
    ...(typeof raw.enabled === "boolean" ? { enabled: raw.enabled } : {})
  };
}

function normalizedEnabledSettings(value: unknown): { enabled?: boolean } {
  const raw = objectValue(value);
  return typeof raw.enabled === "boolean" ? { enabled: raw.enabled } : {};
}

function normalizedPiSettings(value: unknown): NonNullable<NonNullable<RunnerLocalSettings["providers"]>["pi-coding-agent"]> {
  const raw = objectValue(value);
  const command = cleanString(raw.command);
  const cwd = cleanString(raw.cwd);
  const timeoutMs = Number(raw.timeoutMs);
  return {
    ...(command ? { command } : {}),
    ...(cwd ? { cwd } : {}),
    ...(typeof raw.enabled === "boolean" ? { enabled: raw.enabled } : {}),
    ...(Number.isInteger(timeoutMs) && timeoutMs > 0 ? { timeoutMs } : {})
  };
}

function normalizedVoiceSettings(value: unknown): VoiceLocalSettings {
  const raw = objectValue(value);
  const asrBaseUrl = cleanString(raw.asrBaseUrl);
  const asrApiKeyRef = cleanString(raw.asrApiKeyRef);
  const asrModel = cleanString(raw.asrModel);
  const ttsBaseUrl = cleanString(raw.ttsBaseUrl);
  const ttsApiKeyRef = cleanString(raw.ttsApiKeyRef);
  const ttsModel = cleanString(raw.ttsModel);
  const ttsVoice = cleanString(raw.ttsVoice);
  return {
    ...(asrBaseUrl ? { asrBaseUrl } : {}),
    ...(asrApiKeyRef ? { asrApiKeyRef } : {}),
    ...(asrModel ? { asrModel } : {}),
    ...(ttsBaseUrl ? { ttsBaseUrl } : {}),
    ...(ttsApiKeyRef ? { ttsApiKeyRef } : {}),
    ...(ttsModel ? { ttsModel } : {}),
    ...(ttsVoice ? { ttsVoice } : {}),
    ...(typeof raw.autoSpeak === "boolean" ? { autoSpeak: raw.autoSpeak } : {})
  };
}

function isMissingFileError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
