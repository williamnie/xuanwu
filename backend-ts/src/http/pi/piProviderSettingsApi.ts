import { type OAuthModelCall, callOAuthModelWithRuntime, modelToCall } from "./piProviderModelCall.ts";
import { type SecretService, createDatabaseSecretService } from "../../security/secrets/service.ts";
import type { PiOpenAICodexModelDiscovery, PiOAuthRuntimeFactory } from "./piOAuthApi.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { readModelsConfig, modelsPath, PROVIDER_PRESETS, stripUndefined, knownModel, normalizeModelOverride, normalizeModel, modelIDsFromText, providerCredentialConfigured, publicModelIDs, userAgentFromHeaders, deleteProviderSettings, oauthModelDiscoveryResult, probeApiKeyProvider } from "./piProviderModels.ts";
import { cleanString, isRecord } from "../../util/values.ts";
import { HttpError, parseJsonBody, json } from "../errors.ts";
import { createPiActionEvent, getPiSupervisor } from "../../db/repositories/pi.ts";
import { getModels, getProviders, type KnownProvider } from "@earendil-works/pi-ai/compat";
import { dirname } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { selectedCredentialSource, credentialSource, type CredentialSource } from "../../pi/runtime/piModelRuntime.ts";
import type { Router } from "../router.ts";
import { bt } from "../../i18n/text.ts";

export type PiProviderSettingsContext = {
  database: RunnerDatabase;
  piOpenAICodexModelDiscovery?: PiOpenAICodexModelDiscovery;
  piOAuthRuntime?: PiOAuthRuntimeFactory;
  secrets?: SecretService;
  /** "测试连接"时订阅登录 provider 的真实调用；测试注入替身 */
  oauthModelCall?: OAuthModelCall;
};

export type ModelsConfig = { providers: Record<string, ProviderConfig> };

export type ProviderModelConfig = {
  id: string;
  api?: string;
  baseUrl?: string;
  name?: string;
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
  input?: Array<"text" | "image">;
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextWindow?: number;
  maxTokens?: number;
  headers?: Record<string, string>;
  compat?: Record<string, unknown>;
  [key: string]: unknown;
};

export type ProviderModelOverrideConfig = Omit<ProviderModelConfig, "id" | "api" | "baseUrl">;

export type ProviderConfig = {
  api?: string;
  apiKey?: string;
  apiKeyRef?: string;
  baseUrl?: string;
  headers?: Record<string, string>;
  models?: ProviderModelConfig[];
  modelOverrides?: Record<string, ProviderModelOverrideConfig>;
  [key: string]: unknown;
};

export type PublicProviderSettings = {
  api: string;
  api_key_configured: boolean;
  base_url: string;
  id: string;
  in_use: boolean;
  models: string[];
  user_agent: string;
};

export type ProviderAuthMode = "api_key" | "oauth";

export type ProviderPreset = {
  api: string;
  auth: ProviderAuthMode;
  base_url: string;
  description: string;
  id: string;
  label: string;
  recommended: boolean;
  recommended_model: string;
};

export type ProviderConnectionResult = {
  auth: ProviderAuthMode;
  checked_at: string;
  error?: string;
  http_status?: number;
  message: string;
  models: string[];
  ok: boolean;
  provider_id: string;
  status: "connected" | "failed";
  /** 真的调用了一次选中的模型且成功 */
  model_call?: { model: string; latency_ms: number };
};

export async function listProviderSettings(context: PiProviderSettingsContext) {
  const config = await readModelsConfig(modelsPath(context.database));
  const activeProviderID = getPiSupervisor(context.database)?.model_provider ?? "";
  return { providers: Object.entries(config.providers).map((entry) => publicProviderSettings(entry, context.secrets, activeProviderID)) };
}

export async function upsertProviderSettings(
  context: PiProviderSettingsContext,
  id: string,
  body: Record<string, unknown>
): Promise<PublicProviderSettings> {
  const path = modelsPath(context.database);
  const config = await readModelsConfig(path);
  const current = config.providers[id] ?? {};
  if ((cleanString(body.api) || current.api || "") === "") throw new HttpError(400, "api is required");
  const submittedKey = cleanString(body.api_key) || cleanString(body.apiKey);
  const keyRef = submittedKey === ""
    ? cleanString(current.apiKeyRef)
    : context.secrets!.putOrRotate(providerSecretName(id), submittedKey, "user", `updated provider credential for ${id}`).ref;
  const next = normalizeProviderConfig(id, body, current, keyRef, submittedKey !== "");
  config.providers[id] = next;
  await writeModelsConfig(path, config);
  const publicSettings = publicProviderSettings(
    [id, next],
    context.secrets,
    getPiSupervisor(context.database)?.model_provider ?? ""
  );
  recordProviderSettingsAudit(context.database, id, body, publicSettings);
  return publicSettings;
}

export function providerCatalog() {
  return {
    presets: PROVIDER_PRESETS().map((preset) => ({
      ...preset,
      models: builtinModelCatalog(preset.id)
    }))
  };
}

export async function writeModelsConfig(path: string, config: ModelsConfig): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}

export function normalizeProviderConfig(
  id: string,
  body: Record<string, unknown>,
  current: ProviderConfig,
  apiKeyRef: string,
  credentialChanged: boolean
): ProviderConfig {
  const api = cleanString(body.api) || current.api || "";
  if (api === "") throw new HttpError(400, "api is required");
  const selection = hasOwn(body, "models")
    ? normalizeModelSelection(body.models, id)
    : { models: current.models ?? [], modelOverrides: current.modelOverrides ?? {} };
  return stripUndefined({
    ...current,
    api,
    apiKey: credentialChanged ? undefined : cleanString(current.apiKey) || undefined,
    apiKeyRef: apiKeyRef || undefined,
    baseUrl: cleanString(body.base_url) || cleanString(body.baseUrl) || cleanString(current.baseUrl) || undefined,
    headers: nextHeaders(current.headers, body),
    models: selection.models,
    modelOverrides: selection.modelOverrides
  });
}

export function normalizeModelSelection(
  value: unknown,
  providerID: string
): { models: ProviderModelConfig[]; modelOverrides: Record<string, ProviderModelOverrideConfig> } {
  const models: ProviderModelConfig[] = [];
  const modelOverrides: Record<string, ProviderModelOverrideConfig> = {};
  for (const item of modelItems(value)) {
    const id = cleanString(isRecord(item) ? item.id : item);
    if (!id) continue;
    if (knownModel(providerID, id)) modelOverrides[id] = normalizeModelOverride(item);
    else models.push(normalizeModel(providerID, item) ?? { id });
  }
  return { models, modelOverrides };
}

export function modelItems(value: unknown): unknown[] {
  if (typeof value === "string") return modelIDsFromText(value);
  return Array.isArray(value) ? value : [];
}

export function publicProviderSettings(
  [id, provider]: [string, ProviderConfig],
  secrets?: SecretService,
  activeProviderID = ""
): PublicProviderSettings {
  return {
    id,
    api: provider.api ?? "",
    api_key_configured: providerCredentialConfigured(provider, secrets),
    base_url: provider.baseUrl ?? "",
    in_use: activeProviderID === id,
    models: publicModelIDs(provider),
    user_agent: userAgentFromHeaders(provider.headers)
  };
}

export function providerSecretName(providerID: string): string {
  return `pi/provider/${encodeURIComponent(providerID)}/api-key`;
}

export function nextHeaders(current: Record<string, string> | undefined, body: Record<string, unknown>): Record<string, string> | undefined {
  const headers = { ...(current ?? {}) };
  if (!hasOwn(body, "user_agent") && !hasOwn(body, "userAgent")) return emptyAsUndefined(headers);
  const userAgent = cleanString(body.user_agent) || cleanString(body.userAgent);
  if (userAgent === "") delete headers["User-Agent"];
  else headers["User-Agent"] = userAgent;
  return emptyAsUndefined(headers);
}

export function emptyAsUndefined(value: Record<string, string>): Record<string, string> | undefined {
  return Object.keys(value).length === 0 ? undefined : value;
}

export async function parseObjectBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await parseJsonBody(request);
    return isRecord(body) ? body : {};
  } catch (error) {
    if (error instanceof HttpError) throw new HttpError(400, bt("b.http.pi.piProviderSettingsApi.1"));
    throw error;
  }
}

export function providerID(request: Request): string {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const value = decodeURIComponent(parts[parts.indexOf("provider-settings") + 1] ?? "").trim();
  if (value === "") throw new HttpError(400, bt("b.http.pi.piProviderSettingsApi.2"));
  return value;
}

export function builtinModelCatalog(providerID: string) {
  if (!getProviders().includes(providerID as KnownProvider)) return [];
  return getModels(providerID as KnownProvider).map((model) => ({
    id: model.id,
    name: model.name,
    reasoning: model.reasoning
  }));
}

export function recordProviderSettingsAudit(
  database: RunnerDatabase,
  providerID: string,
  body: Record<string, unknown>,
  settings: PublicProviderSettings
): void {
  createPiActionEvent(database, {
    action_id: `provider-settings:${providerID}:${crypto.randomUUID()}`,
    actor: "user",
    event_type: "provider_settings_updated",
    payload_json: JSON.stringify({
      api: settings.api,
      credential_changed: cleanString(body.api_key) !== "" || cleanString(body.apiKey) !== "",
      base_url: auditBaseUrl(settings.base_url),
      models: settings.models,
      provider_id: providerID,
      source: "settings_http"
    }),
    reason: `updated provider settings for ${providerID}`,
    result_json: JSON.stringify({ credential_configured: settings.api_key_configured, status: "succeeded" })
  });
}

export function auditBaseUrl(value: string): string {
  if (!value) return "";
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return "invalid";
  }
}

export function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

export function registerPiProviderSettingsRoutes(
  router: Router,
  context: PiProviderSettingsContext
): void {
  const activeContext = { ...context, secrets: context.secrets ?? createDatabaseSecretService(context.database) };
  router.get("/api/pi/provider-settings", async () => json(await listProviderSettings(activeContext)));
  router.get("/api/pi/provider-settings/catalog", () => json(providerCatalog()));
  router.put("/api/pi/provider-settings/:id", async (request) => {
    return json(await upsertProviderSettings(activeContext, providerID(request), await parseObjectBody(request)));
  });
  router.delete("/api/pi/provider-settings/:id", async (request) => {
    return json(await deleteProviderSettings(activeContext, providerID(request)));
  });
  router.post("/api/pi/provider-settings/:id/models", async (request) => {
    return json(await discoverProviderModels(activeContext, providerID(request), await parseObjectBody(request)));
  });
  router.post("/api/pi/provider-settings/:id/test-connection", async (request) => {
    return json(await testProviderConnection(activeContext, providerID(request), await parseObjectBody(request)));
  });
}

export async function testProviderConnection(
  context: PiProviderSettingsContext,
  id: string,
  body: Record<string, unknown>
): Promise<ProviderConnectionResult> {
  const startedAt = Date.now();
  const config = await readModelsConfig(modelsPath(context.database));
  const current = config.providers[id] ?? {};
  const preset = PROVIDER_PRESETS().find((item) => item.id === id);
  const result = await discoverProviderModels(context, id, body, current, preset, modelToCall(body));
  recordProviderConnectionAudit(context.database, id, body, current, preset, result, Date.now() - startedAt);
  return result;
}

export async function discoverProviderModels(
  context: PiProviderSettingsContext,
  id: string,
  body: Record<string, unknown>,
  current?: ProviderConfig,
  preset?: ProviderPreset,
  /** "测试连接"时要真的调一次的模型；只列模型时为空 */
  callModelId = ""
): Promise<ProviderConnectionResult> {
  let source: CredentialSource | undefined;
  try { if (body.credential_source !== undefined) source = credentialSource(body.credential_source); }
  catch { throw new HttpError(400, "credential_source must be stored or codex_login"); }
  if (source === "codex_login" && (id !== "openai-codex" || Object.entries(body).some(([key, value]) =>
    key !== "credential_source" && /token|secret|credential|api.?key/i.test(key) && value !== "" && value !== undefined))) {
    throw new HttpError(400, "codex_login accepts a source selection, not credentials");
  }
  const config = current ? undefined : await readModelsConfig(modelsPath(context.database));
  const activeCurrent = current ?? config?.providers[id] ?? {};
  const activePreset = preset ?? PROVIDER_PRESETS().find((item) => item.id === id);
  // 预设标为 OAuth 的（Codex），或网页声明这是订阅登录连接（TD-8：任意支持 OAuth 的 SDK provider）。
  if ((activePreset?.auth ?? "api_key") === "oauth" || body.auth === "oauth") {
    const discovered = await oauthModelDiscoveryResult(context, id, source);
    return discovered.ok && callModelId ? await withOAuthModelCall(context, id, source, callModelId, discovered) : discovered;
  }
  return await probeApiKeyProvider(id, body, activeCurrent, activePreset, context.secrets!, callModelId);
}

/** 订阅登录：用已保存的连接方式调一次模型。网页选的连接方式还没保存时没法按它调，只报目录并说明。 */
async function withOAuthModelCall(
  context: PiProviderSettingsContext, id: string, source: CredentialSource | undefined, modelId: string, discovered: ProviderConnectionResult
): Promise<ProviderConnectionResult> {
  if (source !== undefined && source !== selectedCredentialSource(context.database)) {
    return { ...discovered, message: bt("b.http.pi.piProviderSettingsApi.3", { message: discovered.message, modelId }) };
  }
  const call = await (context.oauthModelCall ?? callOAuthModelWithRuntime)(context.database, id, modelId);
  if (!call.ok) return { ...discovered, ok: false, status: "failed", error: call.error, message: bt("b.http.pi.piProviderSettingsApi.4", { modelId, message: call.message }) };
  return { ...discovered, message: bt("b.http.pi.piProviderSettingsApi.5", { modelId, modelsLength: discovered.models.length }), model_call: { model: modelId, latency_ms: call.latency_ms } };
}

export function recordProviderConnectionAudit(
  database: RunnerDatabase,
  providerID: string,
  body: Record<string, unknown>,
  current: ProviderConfig,
  preset: ProviderPreset | undefined,
  result: ProviderConnectionResult,
  durationMs: number
): void {
  const api = cleanString(body.api) || current.api || preset?.api || "";
  const baseUrl = cleanString(body.base_url) || cleanString(body.baseUrl) || current.baseUrl || preset?.base_url || "";
  createPiActionEvent(database, {
    action_id: `provider-connection-test:${providerID}:${crypto.randomUUID()}`,
    actor: "user",
    error: result.error || "",
    event_type: "provider_connection_tested",
    payload_json: JSON.stringify({
      api,
      auth: result.auth,
      base_url: auditBaseUrl(baseUrl),
      provider_id: providerID,
      source: "settings_http"
    }),
    reason: `tested provider connection for ${providerID}`,
    result_json: JSON.stringify({
      discovered_model_count: result.models.length,
      duration_ms: Math.max(0, Math.round(durationMs)),
      http_status: result.http_status,
      status: result.status
    })
  });
}
