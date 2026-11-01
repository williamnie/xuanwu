import { codexLoginService, createPiModelRuntime, selectedCredentialSource, type CredentialSource } from "../../pi/runtime/piModelRuntime.ts";
import { dirname, join } from "node:path";
import type { OAuthAuthInfo, OAuthCredentials } from "@earendil-works/pi-ai";
import type { PiOAuthContext, PiOAuthRuntime } from "./piOAuthApi.model.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { createPiActionEvent } from "../../db/repositories/pi.ts";
import { updatePiCredential } from "./piCredentialFile.ts";
import { type PiOAuthFailureDiagnostic } from "./piOAuthDiagnostics.ts";
import type { LoginState, LoginAbortReason } from "./piOAuthApi.model.ts";

export const OPENAI_CODEX_PROVIDER = "openai-codex";

export const RUNNER_OAUTH_ORIGINATOR = "pi-agent";

export const DEFAULT_OAUTH_LOGIN_TIMEOUT_MS = 10 * 60_000;

/** 进行中/最近一次的登录会话，按「凭据文件 + provider」区分：同一 provider 同时只有一个。 */
export const loginStates = new Map<string, LoginState>();

export function loginKey(db: RunnerDatabase, provider: string): string {
  return `${piAuthPath(db)}#${provider}`;
}

/** 文案里的服务商叫法：openai-codex 沿用旧称「Codex」。 */
export function providerLabel(state: Pick<LoginState, "provider" | "providerName">): string {
  return state.provider === OPENAI_CODEX_PROVIDER ? "Codex" : state.providerName || state.provider;
}

export async function completeLogin(
  db: RunnerDatabase,
  credentials: OAuthCredentials,
  state: LoginState,
  persistInjectedCredential: boolean
): Promise<void> {
  if (state.abortController.signal.aborted || loginStates.get(loginKey(db, state.provider)) !== state) return;
  if (persistInjectedCredential) {
    state.phase = "credential_storage";
    await updatePiCredential(piAuthPath(db), state.provider, { ...credentials, type: "oauth" });
  }
  state.status = "authenticated";
  state.authUrl = undefined;
  state.instructions = undefined;
  state.error = undefined;
  state.prompt = null;
  state.message = `${providerLabel(state)} OAuth 登录成功`;
  state.phase = "complete";
  recordOAuthAudit(db, "provider_oauth_configured", "succeeded", "", state);
}

export async function hasStoredPiCredential(authPath: string, provider = OPENAI_CODEX_PROVIDER): Promise<boolean> {
  const { readStoredCredential } = await import("@earendil-works/pi-coding-agent");
  return readStoredCredential(provider, authPath) !== undefined;
}

export function pendingState(
  timeoutMs: number,
  provider: { id: string; name: string } = { id: OPENAI_CODEX_PROVIDER, name: OPENAI_CODEX_PROVIDER },
  autoSelect = false
): LoginState {
  const started = Date.now();
  const state: LoginState = {
    attemptId: crypto.randomUUID(),
    abortController: new AbortController(),
    autoSelect,
    events: [],
    expiresAt: new Date(started + Math.max(1, timeoutMs)).toISOString(),
    phase: "initializing_runtime",
    prompt: null,
    provider: provider.id,
    providerName: provider.name,
    startedAt: new Date(started).toISOString(),
    status: "pending"
  };
  state.timeout = setTimeout(() => {
    if (state.status !== "pending") return;
    state.abortReason = "timeout";
    state.abortController.abort(new Error("oauth_login_timeout"));
  }, Math.max(1, timeoutMs));
  return state;
}

export function piAuthPath(db: RunnerDatabase): string {
  return join(dirname(db.path), "pi-runtime", "agent", "auth.json");
}

export function piModelsPath(db: RunnerDatabase): string {
  return join(dirname(db.path), "pi-runtime", "agent", "models.json");
}

/** 登录/退出用的 runtime：测试注入的优先，否则用玄武自己的凭据文件（stored，不碰本机 Codex/Pi）。 */
export async function oauthRuntimeFor(context: PiOAuthContext): Promise<PiOAuthRuntime> {
  if (context.piOAuthRuntime) return await context.piOAuthRuntime(context.database);
  return await createOAuthRuntime(context.database, undefined, undefined, "stored");
}

export async function createOAuthRuntime(db: RunnerDatabase, signal?: AbortSignal, source?: CredentialSource, mode: "assistant" | "stored" = "assistant") {
  const [{ registerBunOAuthFlows }, sdk] = await Promise.all([
    import("@earendil-works/pi-ai/bun-oauth"),
    import("@earendil-works/pi-coding-agent")
  ]);
  registerBunOAuthFlows();
  return await createPiModelRuntime(sdk, {
    database: db, source, mode,
    authPath: piAuthPath(db),
    modelsPath: piModelsPath(db),
    refreshOnCreate: false,
    signal
  });
}

export async function cancelPendingLogin(state: LoginState, reason: Exclude<LoginAbortReason, "timeout">): Promise<void> {
  if (state.status !== "pending") return;
  state.abortReason = reason;
  state.abortController.abort(new Error(`oauth_login_${reason}`));
  await state.completion;
}

export function publicLoginFailure(state: LoginState, diagnostic?: PiOAuthFailureDiagnostic): { code: string; message: string } {
  const label = providerLabel(state);
  if (state.abortReason === "timeout") {
    return { code: "oauth_login_timeout", message: `${label} OAuth 登录已超时，请重新生成登录地址` };
  }
  if (state.abortReason === "restarted") {
    return { code: "oauth_login_restarted", message: `已生成新的 ${label} OAuth 登录地址` };
  }
  if (state.abortReason === "logout") {
    return { code: "oauth_login_cancelled", message: `${label} OAuth 登录已取消` };
  }
  const detail = diagnostic?.category === "network" ? "后端网络请求失败"
    : diagnostic?.category === "provider_http" ? `交换凭据失败（HTTP ${diagnostic.http_status}）`
    : diagnostic?.category === "credential_storage" ? "本地凭据读写失败"
    : diagnostic?.category === "runtime_sync" ? "凭据已保存，但本地模型状态同步失败"
    : diagnostic?.category === "invalid_token_response" ? "授权服务返回的凭据格式异常"
    : diagnostic?.category === "callback" ? "授权回调失败"
    : "授权流程失败";
  return { code: "oauth_login_failed", message: `${label} OAuth 登录失败：${detail}。请查看服务日志 [pi-oauth]（诊断 ID：${state.attemptId}），然后重新生成登录地址` };
}

export function withRunnerOAuthOriginator(info: OAuthAuthInfo): OAuthAuthInfo {
  try {
    const url = new URL(info.url);
    if (url.origin !== "https://auth.openai.com" || url.pathname !== "/oauth/authorize") return info;
    url.searchParams.set("originator", RUNNER_OAUTH_ORIGINATOR);
    return { ...info, url: url.toString() };
  } catch {
    return info;
  }
}

export function recordOAuthAudit(
  db: RunnerDatabase,
  eventType: string,
  status: string,
  error = "",
  state?: LoginState,
  diagnostic?: PiOAuthFailureDiagnostic,
  providerId = state?.provider ?? OPENAI_CODEX_PROVIDER
): void {
  const details = state ? {
    attempt_id: state.attemptId,
    phase: state.phase,
    elapsed_ms: Math.max(0, Date.now() - Date.parse(state.startedAt)),
    ...(eventType === "provider_oauth_login_started" ? {
      proxy_env: {
        http: Boolean(process.env.HTTP_PROXY || process.env.http_proxy),
        https: Boolean(process.env.HTTPS_PROXY || process.env.https_proxy),
        all: Boolean(process.env.ALL_PROXY || process.env.all_proxy)
      }
    } : {}),
    ...diagnostic
  } : {};
  console.info("[pi-oauth]", JSON.stringify({ event: eventType, provider: providerId, status, error, ...details }));
  createPiActionEvent(db, {
    action_id: `provider-oauth:${providerId}:${crypto.randomUUID()}`,
    actor: "user",
    error,
    event_type: eventType,
    payload_json: JSON.stringify({ provider_id: providerId, source: "settings_http" }),
    reason: `${eventType} for ${providerId}`,
    result_json: JSON.stringify({ status, ...details })
  });
}
