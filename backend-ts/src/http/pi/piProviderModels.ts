import { isMissingFile as isMissingFileError } from "../../util/fs.ts";
import { type ProviderPreset, type ModelsConfig, type ProviderModelConfig, type ProviderModelOverrideConfig, type ProviderConfig, type PiProviderSettingsContext, type ProviderConnectionResult, writeModelsConfig, providerSecretName } from "./piProviderSettingsApi.ts";
import { cleanString, isRecord } from "../../util/values.ts";
import type { SecretService } from "../../security/secrets/service.ts";
import { HttpError } from "../errors.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { getModel, type Model } from "@earendil-works/pi-ai/compat";
import { dirname, join } from "node:path";
import { readFile } from "node:fs/promises";
import { callApiKeyModel } from "./piProviderModelCall.ts";
import { SecretStoreError } from "../../security/secrets/contracts.ts";
import { registerSecretForRedaction } from "../../security/redactionRegistry.ts";
import { discoverPiOpenAICodexModels, isPiOpenAICodexOAuthConfigured, removePiOpenAICodexOAuthCredential, discoverPiOAuthProviderModels } from "./piOAuthApi.ts";
import { createPiActionEvent, getPiSupervisor } from "../../db/repositories/pi.ts";
import { codexLoginFailureCode } from "../../pi/runtime/codexLoginCredentials.ts";
import { selectedCredentialSource, type CredentialSource } from "../../pi/runtime/piModelRuntime.ts";
import { bt } from "../../i18n/text.ts";

export const PROVIDER_PRESETS = (): ProviderPreset[] => ([
  {
    api: "openai-responses",
    auth: "api_key",
    base_url: "https://api.openai.com/v1",
    description: bt("b.http.pi.piProviderModels.1"),
    id: "openai",
    label: "OpenAI",
    recommended: true,
    recommended_model: "gpt-5.4"
  },
  {
    api: "openai-codex-responses",
    auth: "oauth",
    base_url: "",
    description: bt("b.http.pi.piProviderModels.2"),
    id: "openai-codex",
    label: "Codex",
    recommended: false,
    recommended_model: "gpt-5.4"
  },
  {
    api: "anthropic",
    auth: "api_key",
    base_url: "https://api.anthropic.com/v1",
    description: bt("b.http.pi.piProviderModels.3"),
    id: "anthropic",
    label: "Anthropic",
    recommended: false,
    recommended_model: "claude-sonnet-4-6"
  }
]);

export async function readModelsConfig(path: string): Promise<ModelsConfig> {
  try {
    return normalizeModelsConfig(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if (isMissingFileError(error)) return { providers: {} };
    if (error instanceof SyntaxError) throw new HttpError(400, bt("b.http.pi.piProviderModels.4"));
    throw error;
  }
}

export function normalizeModelsConfig(value: unknown): ModelsConfig {
  const raw = isRecord(value) ? value : {};
  const providers = isRecord(raw.providers) ? raw.providers : {};
  const normalized: ModelsConfig = { providers: {} };
  for (const [id, provider] of Object.entries(providers)) {
    if (!isRecord(provider)) continue;
    normalized.providers[id] = stripUndefined({
      ...provider,
      api: cleanString(provider.api),
      apiKey: cleanString(provider.apiKey) || undefined,
      apiKeyRef: cleanString(provider.apiKeyRef) || undefined,
      baseUrl: cleanString(provider.baseUrl) || undefined,
      headers: isStringRecord(provider.headers) ? provider.headers : undefined,
      models: normalizeModels(provider.models, id),
      modelOverrides: normalizeModelOverrides(provider.modelOverrides)
    });
  }
  return normalized;
}

export function normalizeModels(value: unknown, providerID: string): ProviderModelConfig[] {
  if (typeof value === "string") return modelIDsFromText(value).map((id) => modelConfig(providerID, id));
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => normalizeModel(providerID, item))
    .filter((model): model is ProviderModelConfig => !!model);
}

export function normalizeModel(providerID: string, value: unknown): ProviderModelConfig | undefined {
  const id = cleanString(isRecord(value) ? value.id : value);
  if (!id) return undefined;
  return stripUndefined({
    ...modelConfig(providerID, id),
    ...(isRecord(value) ? value : {}),
    id
  });
}

export function normalizeModelOverrides(value: unknown): Record<string, ProviderModelOverrideConfig> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value)
    .map(([id, override]) => [cleanString(id), normalizeModelOverride(override)])
    .filter(([id]) => id !== ""));
}

export function normalizeModelOverride(value: unknown): ProviderModelOverrideConfig {
  if (!isRecord(value)) return {};
  return stripUndefined({
    name: typeof value.name === "string" ? value.name : undefined,
    reasoning: typeof value.reasoning === "boolean" ? value.reasoning : undefined,
    thinkingLevelMap: isRecord(value.thinkingLevelMap)
      ? value.thinkingLevelMap as Record<string, string | null>
      : undefined,
    input: Array.isArray(value.input) ? value.input.filter(isModelInput) : undefined,
    cost: isModelCost(value.cost) ? value.cost : undefined,
    contextWindow: typeof value.contextWindow === "number" ? value.contextWindow : undefined,
    maxTokens: typeof value.maxTokens === "number" ? value.maxTokens : undefined,
    headers: isStringRecord(value.headers) ? value.headers : undefined,
    compat: isRecord(value.compat) ? value.compat : undefined
  });
}

export function modelConfig(providerID: string, id: string): ProviderModelConfig {
  const model = knownModel(providerID, id);
  if (!model) return { id };
  return stripUndefined({
    id,
    api: undefined,
    baseUrl: undefined,
    name: model.name,
    reasoning: model.reasoning,
    thinkingLevelMap: model.thinkingLevelMap,
    input: model.input,
    cost: model.cost,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    headers: model.headers,
    compat: model.compat as Record<string, unknown> | undefined
  });
}

export function knownModel(providerID: string, id: string) {
  const lookup = getModel as unknown as (provider: string, modelID: string) => Model<any> | undefined;
  return lookup(providerID, id);
}

export function modelIDsFromText(value: string): string[] {
  return value.split(/[,\n]/).map((item) => item.trim()).filter(Boolean);
}

export function providerCredentialConfigured(provider: ProviderConfig, secrets?: SecretService): boolean {
  if (cleanString(provider.apiKey) !== "") return true;
  const ref = cleanString(provider.apiKeyRef);
  if (ref === "" || !secrets) return false;
  return secrets.describe(ref)?.status === "active";
}

export function userAgentFromHeaders(headers: Record<string, string> | undefined): string {
  return cleanString(headers?.["User-Agent"]);
}

export function modelsPath(db: RunnerDatabase): string {
  return join(dirname(db.path), "pi-runtime", "agent", "models.json");
}

export function publicModelIDs(provider: ProviderConfig): string[] {
  const ids = [
    ...(provider.models ?? []).map((model) => model.id),
    ...Object.keys(provider.modelOverrides ?? {})
  ].filter(Boolean);
  return [...new Set(ids)];
}

export function isModelInput(value: unknown): value is "text" | "image" {
  return value === "text" || value === "image";
}

export function isModelCost(value: unknown): value is ProviderModelConfig["cost"] {
  return isRecord(value) &&
    typeof value.input === "number" &&
    typeof value.output === "number" &&
    typeof value.cacheRead === "number" &&
    typeof value.cacheWrite === "number";
}

export function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}

export function stripUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

export async function deleteProviderSettings(context: PiProviderSettingsContext, id: string) {
  const supervisor = getPiSupervisor(context.database);
  if (supervisor?.model_provider === id) {
    throw new HttpError(409, bt("b.http.pi.piProviderModels.5"));
  }
  const path = modelsPath(context.database);
  const config = await readModelsConfig(path);
  const current = config.providers[id];
  const configured = current !== undefined;
  if (configured) {
    delete config.providers[id];
    await writeModelsConfig(path, config);
  }
  const secretRef = cleanString(current?.apiKeyRef) || `secret://${providerSecretName(id).split("/").map(encodeURIComponent).join("/")}`;
  const secret = context.secrets!.describe(secretRef);
  const credentialRevoked = secret?.status === "active";
  if (credentialRevoked) {
    context.secrets!.revoke(secretRef, "user", `deleted provider connection ${id}`);
  }
  const oauthDisconnected = id === "openai-codex"
    ? await removePiOpenAICodexOAuthCredential(context.database)
    : false;
  recordProviderSettingsDeletedAudit(context.database, id, {
    configured,
    credentialRevoked,
    oauthDisconnected
  });
  return {
    credential_revoked: credentialRevoked,
    deleted: configured || credentialRevoked || oauthDisconnected,
    oauth_disconnected: oauthDisconnected,
    provider_id: id
  };
}

export async function oauthModelDiscoveryResult(context: PiProviderSettingsContext, id: string, source?: CredentialSource): Promise<ProviderConnectionResult> {
  if (id !== "openai-codex") return await genericOAuthModelDiscoveryResult(context, id);
  const configured = await isPiOpenAICodexOAuthConfigured(context.database, source);
  const failure = (error: string, message: string): ProviderConnectionResult => ({
    auth: "oauth",
    checked_at: new Date().toISOString(),
    error,
    message,
    models: [],
    ok: false,
    provider_id: id,
    status: "failed"
  });
  if (!configured) return selectedCredentialSource(context.database, source) === "codex_login"
    ? failure("codex_login_missing", bt("b.http.pi.piProviderModels.6"))
    : failure("oauth_not_configured", bt("b.http.pi.piProviderModels.7"));
  try {
    const discover = context.piOpenAICodexModelDiscovery ?? discoverPiOpenAICodexModels;
    const models = modelIDsFromPayload(await discover(context.database, undefined, source));
    if (models.length === 0) return failure("model_list_empty", bt("b.http.pi.piProviderModels.8"));
    return {
      auth: "oauth",
      checked_at: new Date().toISOString(),
      message: bt("b.http.pi.piProviderModels.9", { modelsLength: models.length }),
      models,
      ok: true,
      provider_id: id,
      status: "connected"
    };
  } catch (error) {
    if (selectedCredentialSource(context.database, source) === "codex_login") {
      return failure(codexLoginFailureCode(error), bt("b.http.pi.piProviderModels.10"));
    }
    return failure("model_api_failed", bt("b.http.pi.piProviderModels.11"));
  }
}

/** 非 Codex 的订阅登录 provider：凭据在玄武的 auth.json，模型取 SDK 目录（TD-8 L4）。 */
async function genericOAuthModelDiscoveryResult(context: PiProviderSettingsContext, id: string): Promise<ProviderConnectionResult> {
  const result = (ok: boolean, models: string[], error: string, message: string): ProviderConnectionResult => ({
    auth: "oauth",
    checked_at: new Date().toISOString(),
    ...(ok ? {} : { error }),
    message,
    models,
    ok,
    provider_id: id,
    status: ok ? "connected" : "failed"
  });
  let models: string[] | null;
  try {
    models = await discoverPiOAuthProviderModels(context, id);
  } catch (error) {
    if (error instanceof HttpError) return result(false, [], "oauth_provider_unsupported", error.message);
    return result(false, [], "model_api_failed", bt("b.http.pi.piProviderModels.12"));
  }
  if (models === null) return result(false, [], "oauth_not_configured", bt("b.http.pi.piProviderModels.13"));
  if (models.length === 0) return result(false, [], "model_list_empty", bt("b.http.pi.piProviderModels.14"));
  return result(true, models, "", bt("b.http.pi.piProviderModels.15", { modelsLength: models.length }));
}

export async function probeApiKeyProvider(
  id: string,
  body: Record<string, unknown>,
  current: ProviderConfig,
  preset: ProviderPreset | undefined,
  secrets: SecretService,
  /** 给了就在列出模型后真的调用一次这个模型（"测试连接"）；模型发现接口不传 */
  callModelId = ""
): Promise<ProviderConnectionResult> {
  const api = cleanString(body.api) || current.api || preset?.api || "";
  const submittedKey = cleanString(body.api_key) || cleanString(body.apiKey);
  if (submittedKey !== "") registerSecretForRedaction(submittedKey);
  const baseUrl = cleanString(body.base_url) || cleanString(body.baseUrl) || current.baseUrl || preset?.base_url || "";
  const failure = (error: string, message: string, httpStatus?: number): ProviderConnectionResult => ({
    auth: "api_key",
    checked_at: new Date().toISOString(),
    error,
    ...(httpStatus ? { http_status: httpStatus } : {}),
    message,
    models: [],
    ok: false,
    provider_id: id,
    status: "failed"
  });
  let apiKey = submittedKey || cleanString(current.apiKey);
  if (apiKey === "" && cleanString(current.apiKeyRef) !== "") {
    try {
      apiKey = secrets.resolve(current.apiKeyRef!);
    } catch (error) {
      if (error instanceof SecretStoreError) return failure(error.code, error.message);
      throw error;
    }
  }
  if (!apiKey) return failure("api_key_required", bt("b.http.pi.piProviderModels.16"));
  let url: URL;
  try {
    url = providerModelsURL(baseUrl);
  } catch (error) {
    return failure("invalid_base_url", error instanceof Error ? error.message : bt("b.http.pi.piProviderModels.17"));
  }
  try {
    const response = await fetch(url, {
      headers: providerDiscoveryHeaders(api, apiKey),
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) {
      return failure("provider_http_error", `Provider returned HTTP ${response.status}`, response.status);
    }
    const models = await discoveredModelIDs(response);
    if (models.length === 0) return failure("model_list_empty", bt("b.http.pi.piProviderModels.18"), response.status);
    const call = callModelId ? await callApiKeyModel(api, baseUrl, apiKey, callModelId) : null;
    if (call && !call.ok) return { ...failure(call.error, bt("b.http.pi.piProviderModels.19", { callModelId, message: call.message }), response.status), models };
    return {
      auth: "api_key",
      checked_at: new Date().toISOString(),
      http_status: response.status,
      message: call?.ok ? bt("b.http.pi.piProviderModels.20", { callModelId, modelsLength: models.length }) : bt("b.http.pi.piProviderModels.9", { modelsLength: models.length }),
      ...(call?.ok ? { model_call: { model: callModelId, latency_ms: call.latency_ms } } : {}),
      models,
      ok: true,
      provider_id: id,
      status: "connected"
    };
  } catch (error) {
    const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return failure(timeout ? "provider_timeout" : "provider_unreachable", timeout ? "Provider connection timed out" : "Provider connection failed");
  }
}

export function providerModelsURL(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(bt("b.http.pi.piProviderModels.21"));
  if (url.username || url.password) throw new Error(bt("b.http.pi.piProviderModels.22"));
  if (url.search || url.hash) throw new Error(bt("b.http.pi.piProviderModels.23"));
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = path.endsWith("/models") ? path : `${path}/models`;
  return url;
}

export function providerDiscoveryHeaders(api: string, apiKey: string): Record<string, string> {
  if (api === "anthropic") {
    return { Accept: "application/json", "anthropic-version": "2023-06-01", "x-api-key": apiKey };
  }
  if (api === "google") return { Accept: "application/json", "x-goog-api-key": apiKey };
  return { Accept: "application/json", Authorization: `Bearer ${apiKey}` };
}

export async function discoveredModelIDs(response: Response): Promise<string[]> {
  const raw = await response.json().catch(() => null);
  return modelIDsFromPayload(raw);
}

export function modelIDsFromPayload(raw: unknown): string[] {
  const values = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.data)
      ? raw.data
      : isRecord(raw) && Array.isArray(raw.models)
        ? raw.models
        : [];
  return [...new Set(values.map((item) => discoveredModelID(item)).filter(Boolean))].slice(0, 200);
}

export function discoveredModelID(value: unknown): string {
  const raw = isRecord(value) ? cleanString(value.id) || cleanString(value.name) : cleanString(value);
  const id = raw.replace(/^models\//, "");
  return id.length <= 256 ? id : "";
}

export function recordProviderSettingsDeletedAudit(
  database: RunnerDatabase,
  providerID: string,
  result: { configured: boolean; credentialRevoked: boolean; oauthDisconnected: boolean }
): void {
  createPiActionEvent(database, {
    action_id: `provider-settings-delete:${providerID}:${crypto.randomUUID()}`,
    actor: "user",
    event_type: "provider_settings_deleted",
    payload_json: JSON.stringify({ provider_id: providerID, source: "settings_http" }),
    reason: `deleted provider settings for ${providerID}`,
    result_json: JSON.stringify({
      credential_status: result.credentialRevoked ? "revoked" : "unchanged",
      oauth_disconnected: result.oauthDisconnected,
      provider_configured: result.configured,
      status: "succeeded"
    })
  });
}
