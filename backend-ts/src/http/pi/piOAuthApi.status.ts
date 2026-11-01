// 订阅登录的状态、provider 列表与退出（TD-8 A3）。openai-codex 的响应额外带旧字段（pi_oauth、codex_login 等）。
import { codexLoginService, selectedCredentialSource, type CredentialSource } from "../../pi/runtime/piModelRuntime.ts";
import type { Provider } from "@earendil-works/pi-ai";
import type { RunnerDatabase } from "../../db/database.ts";
import { HttpError } from "../errors.ts";
import type { PiOAuthContext, PiOAuthRuntime } from "./piOAuthApi.model.ts";
import {
  OPENAI_CODEX_PROVIDER,
  cancelPendingLogin,
  createOAuthRuntime,
  hasStoredPiCredential,
  loginKey,
  loginStates,
  oauthRuntimeFor,
  piAuthPath,
  recordOAuthAudit
} from "./piOAuthApi.recordOAuthAudit.ts";

export async function listOAuthProviders(context: PiOAuthContext) {
  const runtime = await oauthRuntimeFor(context);
  const authPath = piAuthPath(context.database);
  return await Promise.all(runtime.getProviders()
    .filter((provider) => provider.auth.oauth !== undefined)
    .map(async (provider) => ({
      id: provider.id,
      name: provider.name,
      oauth_name: provider.auth.oauth?.name ?? provider.name,
      subscription: provider.auth.oauth?.isSubscription === true,
      configured: await hasStoredPiCredential(authPath, provider.id),
      status: loginStates.get(loginKey(context.database, provider.id))?.status ?? "idle"
    })));
}

/**
 * 订阅登录 provider 的模型目录（Pi SDK 内置；支持联网刷新的顺带刷新一次，刷新失败仍返回内置目录）。
 * 没有玄武保存的订阅凭据时返回 null。
 */
export async function discoverPiOAuthProviderModels(context: PiOAuthContext, providerId: string): Promise<string[] | null> {
  if (!await hasStoredPiCredential(piAuthPath(context.database), providerId)) return null;
  const runtime = await oauthRuntimeFor(context);
  const provider = requireOAuthProvider(runtime, providerId);
  try {
    await runtime.refresh?.({ allowNetwork: true, providers: [providerId], signal: AbortSignal.timeout(10_000) });
  } catch {
    // 刷新只是锦上添花；内置目录足够选模型。
  }
  return [...new Set((runtime.getProvider(providerId) ?? provider).getModels().map((model) => model.id).filter(Boolean))];
}

export function requireOAuthProvider(runtime: PiOAuthRuntime, providerId: string): Provider {
  const provider = runtime.getProvider(providerId);
  if (!provider) throw new HttpError(404, `没有这个模型服务商：${providerId}`);
  if (!provider.auth.oauth) throw new HttpError(400, `${provider.name} 不支持订阅登录`);
  return provider;
}

export async function providerStatusResponse(context: PiOAuthContext, providerId: string, readCodex = true) {
  const db = context.database;
  const state = loginStates.get(loginKey(db, providerId));
  const providerName = state?.providerName
    ?? (providerId === OPENAI_CODEX_PROVIDER ? providerId : requireOAuthProvider(await oauthRuntimeFor(context), providerId).name);
  const configured = await hasStoredPiCredential(piAuthPath(db), providerId);
  const status = state?.status ?? "idle";
  const legacy = providerId === OPENAI_CODEX_PROVIDER ? {
    credential_source: selectedCredentialSource(db),
    pi_oauth: { configured, source: configured ? "stored" : "none", status },
    ...(readCodex ? { codex_login: codexLoginService(db).status() } : {})
  } : {};
  const base = { provider: providerId, provider_name: providerName, configured, ...legacy, status };
  if (!state) return base;
  return {
    ...base,
    auth_url: state.authUrl ?? "",
    error: state.error ?? "",
    events: state.events,
    expires_at: state.expiresAt,
    instructions: state.instructions ?? "",
    message: state.message ?? "",
    prompt: state.prompt,
    started_at: state.startedAt
  };
}

export async function logoutProvider(context: PiOAuthContext, providerId: string) {
  if (providerId !== OPENAI_CODEX_PROVIDER) requireOAuthProvider(await oauthRuntimeFor(context), providerId);
  await removePiOAuthCredential(context, providerId);
  return await providerStatusResponse(context, providerId, false);
}

export async function removePiOAuthCredential(context: PiOAuthContext, providerId: string): Promise<boolean> {
  const db = context.database;
  const key = loginKey(db, providerId);
  const state = loginStates.get(key);
  if (state?.status === "pending") await cancelPendingLogin(state, "logout");
  loginStates.delete(key);
  const configured = await hasStoredPiCredential(piAuthPath(db), providerId);
  if (configured) {
    const runtime = await oauthRuntimeFor(context);
    await runtime.logout(providerId);
    recordOAuthAudit(db, "provider_oauth_logged_out", "succeeded", "", undefined, undefined, providerId);
  }
  return configured;
}

export async function removePiOpenAICodexOAuthCredential(db: RunnerDatabase): Promise<boolean> {
  return await removePiOAuthCredential({ database: db }, OPENAI_CODEX_PROVIDER);
}

export async function isPiOpenAICodexOAuthConfigured(db: RunnerDatabase, source?: CredentialSource): Promise<boolean> {
  if (selectedCredentialSource(db, source) === "codex_login") return codexLoginService(db).status().configured;
  return await hasStoredPiCredential(piAuthPath(db));
}

export async function discoverPiOpenAICodexModels(
  db: RunnerDatabase,
  signal?: AbortSignal,
  source?: CredentialSource
): Promise<string[]> {
  const runtime = await createOAuthRuntime(db, signal, source);
  const result = await runtime.refresh({
    allowNetwork: true,
    force: true,
    providers: [OPENAI_CODEX_PROVIDER],
    signal
  });
  if (result.aborted) throw signal?.reason ?? new Error("Codex model discovery was aborted");
  const refreshError = result.errors.get(OPENAI_CODEX_PROVIDER);
  if (refreshError) throw refreshError;
  const models = await runtime.getAvailable(OPENAI_CODEX_PROVIDER, { signal });
  return [...new Set(models.map((model) => model.id).filter(Boolean))];
}
