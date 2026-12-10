import { type PiOAuthPhase, type PiOAuthFailureDiagnostic, diagnosePiOAuthFailure } from "./piOAuthDiagnostics.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import type { AuthEvent, AuthInteraction, AuthType, Credential, OAuthAuthInfo, OAuthCredentials, OAuthPrompt, Provider, AuthPrompt } from "@earendil-works/pi-ai";
import { type CredentialSource, createPiModelRuntime, codexLoginService, selectedCredentialSource } from "../../pi/runtime/piModelRuntime.ts";
import { modelsPath as piModelsPath } from "./piProviderModels.ts";
import { updatePiCredential } from "./piCredentialFile.ts";
import { createPiActionEvent } from "../../db/repositories/pi.ts";
import { dirname, join } from "node:path";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";
import { bt } from "../../i18n/text.ts";

export type PiOAuthLoginCallbacks = {
  onAuth: (info: OAuthAuthInfo) => void;
  onProgress?: (message: string) => void;
  onPrompt: (prompt: OAuthPrompt) => Promise<string>;
};

export type PiOpenAICodexOAuthLogin = (
  callbacks: PiOAuthLoginCallbacks,
  signal?: AbortSignal
) => Promise<OAuthCredentials>;

export type PiOpenAICodexModelDiscovery = (database: RunnerDatabase, signal?: AbortSignal, source?: CredentialSource) => Promise<string[]>;

/** 登录流程用到的 Pi SDK ModelRuntime 子集；测试可注入带假 provider 的真实 runtime。 */
export type PiOAuthRuntime = {
  getProvider(providerId: string): Provider | undefined;
  getProviders(): readonly Provider[];
  login(providerId: string, type: AuthType, interaction: AuthInteraction): Promise<Credential>;
  logout(providerId: string): Promise<void>;
  refresh?(options: { allowNetwork?: boolean; providers?: string[]; signal?: AbortSignal }): Promise<unknown>;
};

export type PiOAuthRuntimeFactory = (database: RunnerDatabase) => Promise<PiOAuthRuntime>;

export type PiOAuthContext = {
  database: RunnerDatabase;
  piOpenAICodexOAuthLogin?: PiOpenAICodexOAuthLogin;
  piOAuthLoginTimeoutMs?: number;
  piOAuthRuntime?: PiOAuthRuntimeFactory;
  /** 本机 Pi 的 agent 目录（默认 ~/.pi/agent），仅导入用。 */
  localPiAgentDir?: string;
};

/** 路由装配时可注入的登录相关选项（测试用）。 */
export type PiOAuthContextOptions = Omit<PiOAuthContext, "database">;

export type LoginAbortReason = "logout" | "restarted" | "timeout";

/** 给网页的输入请求：去掉 signal，不含任何已提交的内容。 */
export type PiOAuthPromptView = { id: number } & (
  | { type: "text" | "secret" | "manual_code"; message: string; placeholder?: string }
  | { type: "select"; message: string; options: readonly { id: string; label: string; description?: string }[] }
);

export type PendingPiOAuthPrompt = {
  view: PiOAuthPromptView;
  resolve: (value: string) => void;
  reject: (error: Error) => void;
};

export type LoginState = {
  attemptId: string;
  abortController: AbortController;
  abortReason?: LoginAbortReason;
  authUrl?: string;
  completion?: Promise<void>;
  error?: string;
  events: AuthEvent[];
  expiresAt: string;
  instructions?: string;
  /** select 提示自动选第一个（默认）选项：旧版 openai-codex 网页不会回答 select。 */
  autoSelect: boolean;
  message?: string;
  pending?: PendingPiOAuthPrompt;
  phase: PiOAuthPhase;
  prompt: PiOAuthPromptView | null;
  provider: string;
  providerName: string;
  startedAt: string;
  status: "pending" | "authenticated" | "error";
  timeout?: ReturnType<typeof setTimeout>;
};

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
  state.message = bt("b.http.pi.piOAuthApi.1", { providerLabel: providerLabel(state) });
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
    database: db, source, mode, usageSource: "oauth",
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
    return { code: "oauth_login_timeout", message: bt("b.http.pi.piOAuthApi.2", { label }) };
  }
  if (state.abortReason === "restarted") {
    return { code: "oauth_login_restarted", message: bt("b.http.pi.piOAuthApi.3", { label }) };
  }
  if (state.abortReason === "logout") {
    return { code: "oauth_login_cancelled", message: bt("b.http.pi.piOAuthApi.4", { label }) };
  }
  const detail = diagnostic?.category === "network" ? bt("b.http.pi.piOAuthApi.5")
    : diagnostic?.category === "provider_http" ? bt("b.http.pi.piOAuthApi.6", { http_status: diagnostic.http_status })
    : diagnostic?.category === "credential_storage" ? bt("b.http.pi.piOAuthApi.7")
    : diagnostic?.category === "runtime_sync" ? bt("b.http.pi.piOAuthApi.8")
    : diagnostic?.category === "invalid_token_response" ? bt("b.http.pi.piOAuthApi.9")
    : diagnostic?.category === "callback" ? bt("b.http.pi.piOAuthApi.10")
    : bt("b.http.pi.piOAuthApi.11");
  return { code: "oauth_login_failed", message: bt("b.http.pi.piOAuthApi.12", { label, detail, attemptId: state.attemptId }) };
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

// 订阅登录的状态、provider 列表与退出（TD-8 A3）。openai-codex 的响应额外带旧字段（pi_oauth、codex_login 等）。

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
  if (!provider) throw new HttpError(404, bt("b.http.pi.piOAuthApi.13", { providerId }));
  if (!provider.auth.oauth) throw new HttpError(400, bt("b.http.pi.piOAuthApi.14", { name: provider.name }));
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

// 通用订阅登录（TD-8 A3）：`/api/pi/oauth/:provider/login|status|logout|respond`，`:provider` 必须是 Pi SDK 报告支持 OAuth 的。
//
// 流程沿用朱雀 models.ts：SDK 要展示链接或设备码时记进登录会话的 events；要用户输入（授权码、粘贴回调 URL、选登录方式）时挂起，
// 等网页经 respond 提交。用户输入只经过内存交给 SDK，不进日志、审计和响应。
// 旧的 `/api/pi/oauth/openai-codex/*` 就是 `:provider = openai-codex` 的同一路由；响应里额外带旧字段（pi_oauth、codex_login 等），
// 并且不带 `interactive: true` 时 select 自动选默认项（旧网页不会回答 select）。

/** start 最多等这么久拿到第一个交互（链接、设备码、输入），之后网页轮询 status。 */
const FIRST_INTERACTION_WAIT_MS = 15_000;
const MAX_PROMPT_VALUE_LENGTH = 16_384;
let nextPromptId = 1;

export function registerPiOAuthRoutes(router: Router, context: PiOAuthContext): void {
  router.get("/api/pi/oauth/providers", async () => json({ providers: await listOAuthProviders(context) }));
  router.get("/api/pi/oauth/:provider/status", async (request) => json(await providerStatusResponse(context, providerParam(request))));
  router.post("/api/pi/oauth/:provider/login", async (request) => {
    const body = await optionalJsonBody(request);
    return json(await startProviderLogin(context, providerParam(request), body.interactive === true));
  });
  router.post("/api/pi/oauth/:provider/respond", async (request) => {
    const body = await optionalJsonBody(request);
    return json(await respondToPrompt(context, providerParam(request), body.prompt_id, body.value));
  });
  router.post("/api/pi/oauth/:provider/logout", async (request) => json(await logoutProvider(context, providerParam(request))));
}

function providerParam(request: Request): string {
  const segment = new URL(request.url).pathname.split("/").filter(Boolean)[3] ?? "";
  const provider = decodeURIComponent(segment).trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(provider)) throw new HttpError(400, bt("b.http.pi.piOAuthApi.15"));
  return provider;
}

async function optionalJsonBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.trim() === "") return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new HttpError(400, bt("b.http.pi.piOAuthApi.16"));
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, bt("b.http.pi.piOAuthApi.17"));
  return value as Record<string, unknown>;
}

/** 测试注入了旧版 openai-codex 登录函数时直接用它，不建 runtime。 */
function usesInjectedCodexLogin(context: PiOAuthContext, providerId: string): boolean {
  return providerId === OPENAI_CODEX_PROVIDER && context.piOpenAICodexOAuthLogin !== undefined;
}

export async function startProviderLogin(context: PiOAuthContext, providerId: string, interactive = false) {
  const injected = usesInjectedCodexLogin(context, providerId);
  const runtime = injected ? undefined : await oauthRuntimeFor(context);
  const provider = runtime ? requireOAuthProvider(runtime, providerId) : { id: providerId, name: providerId };
  const key = loginKey(context.database, providerId);
  const existing = loginStates.get(key);
  if (existing?.status === "pending") await cancelPendingLogin(existing, "restarted");
  const autoSelect = !interactive && providerId === OPENAI_CODEX_PROVIDER;
  const state = pendingState(context.piOAuthLoginTimeoutMs ?? DEFAULT_OAUTH_LOGIN_TIMEOUT_MS, provider, autoSelect);
  loginStates.set(key, state);
  recordOAuthAudit(context.database, "provider_oauth_login_started", "pending", "", state);
  await waitBounded(beginLogin(context, state, runtime), FIRST_INTERACTION_WAIT_MS);
  if (state.status === "error" && state.events.length === 0 && state.prompt === null) {
    throw new HttpError(502, state.message || bt("b.http.pi.piOAuthApi.18", { name: provider.name }));
  }
  return await providerStatusResponse(context, providerId, false);
}

/** 启动 SDK 登录；返回的 Promise 在第一个交互出现或流程结束时 resolve。 */
export function beginLogin(context: PiOAuthContext, state: LoginState, runtime?: PiOAuthRuntime): Promise<void> {
  let ready: () => void = () => {};
  const firstInteraction = new Promise<void>((resolve) => { ready = resolve; });
  const db = context.database;
  const current = () => loginStates.get(loginKey(db, state.provider)) === state && state.status === "pending";
  const interaction: AuthInteraction = {
    signal: state.abortController.signal,
    notify: (event) => {
      if (!current()) return;
      const normalized = normalizeEvent(event);
      state.events.push(normalized);
      if (normalized.type === "auth_url") {
        state.authUrl = normalized.url;
        state.instructions = normalized.instructions;
      }
      if (normalized.type === "auth_url" || normalized.type === "device_code") {
        state.phase = "provider_login";
        recordOAuthAudit(db, "provider_oauth_authorization_ready", "pending", "", state);
      }
      ready();
    },
    prompt: (prompt) => {
      if (state.autoSelect && prompt.type === "select") return Promise.resolve(prompt.options[0]?.id ?? "");
      const answer = ask(state, prompt, current);
      ready();
      return answer;
    }
  };
  // 超时、重开、退出都会 abort：挂起的输入要一起撤掉，否则等输入的 SDK 流程永远不结束。
  state.abortController.signal.addEventListener("abort", () => clearPrompt(state, new Error("login aborted")), { once: true });
  const injected = usesInjectedCodexLogin(context, state.provider);
  const login = injected ? injectedCodexLogin(context, interaction) : sdkLogin(context, state, interaction, runtime);
  state.completion = login
    .then((credential) => completeLogin(db, credential, state, injected))
    .catch((error) => markLoginFailed(db, state, error))
    .finally(() => {
      clearLoginTimeout(state);
      clearPrompt(state, new Error("login finished"));
      ready();
    });
  return firstInteraction;
}

async function sdkLogin(context: PiOAuthContext, state: LoginState, interaction: AuthInteraction, runtime?: PiOAuthRuntime) {
  const active = runtime ?? await oauthRuntimeFor(context);
  state.phase = "provider_login";
  const credential: Credential = await active.login(state.provider, "oauth", interaction);
  if (credential.type !== "oauth") throw new Error(`${state.provider} OAuth returned a non-OAuth credential`);
  return credential;
}

async function injectedCodexLogin(context: PiOAuthContext, interaction: AuthInteraction) {
  const login = context.piOpenAICodexOAuthLogin;
  if (!login) throw new Error("injected login missing");
  return await login({
    onAuth: (info) => interaction.notify({ type: "auth_url", url: info.url, instructions: info.instructions }),
    onProgress: (message) => interaction.notify({ type: "progress", message }),
    onPrompt: (prompt) => interaction.prompt({ type: "text", message: prompt.message, placeholder: prompt.placeholder })
  }, interaction.signal);
}

function normalizeEvent(event: AuthEvent): AuthEvent {
  if (event.type !== "auth_url") return event;
  const normalized = withRunnerOAuthOriginator({ url: event.url, instructions: event.instructions });
  return { type: "auth_url", url: normalized.url, ...(normalized.instructions !== undefined ? { instructions: normalized.instructions } : {}) };
}

function ask(state: LoginState, prompt: AuthPrompt, current: () => boolean): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (!current()) {
      reject(new Error("login is not running"));
      return;
    }
    clearPrompt(state, new Error("superseded"));
    const id = nextPromptId++;
    const view: PiOAuthPromptView = prompt.type === "select"
      ? { id, type: "select", message: prompt.message, options: prompt.options.map((option) => ({ ...option })) }
      : { id, type: prompt.type, message: prompt.message, ...(prompt.placeholder !== undefined ? { placeholder: prompt.placeholder } : {}) };
    state.pending = { view, resolve, reject };
    state.prompt = view;
    // SDK 用 signal 撤回输入：比如本地回调先收到了授权码，手动粘贴框就不需要了。
    prompt.signal?.addEventListener("abort", () => {
      if (state.pending?.view.id !== id) return;
      state.pending = undefined;
      state.prompt = null;
      reject(new Error("prompt aborted"));
    }, { once: true });
  });
}

function clearPrompt(state: LoginState, reason: Error): void {
  const pending = state.pending;
  state.pending = undefined;
  state.prompt = null;
  pending?.reject(reason);
}

export async function respondToPrompt(context: PiOAuthContext, providerId: string, promptId: unknown, value: unknown) {
  if (typeof promptId !== "number" || !Number.isInteger(promptId)) throw new HttpError(400, "prompt_id 必须是整数");
  if (typeof value !== "string") throw new HttpError(400, "value 必须是字符串");
  if (value.length > MAX_PROMPT_VALUE_LENGTH) throw new HttpError(400, "value 太长");
  const state = loginStates.get(loginKey(context.database, providerId));
  const pending = state?.pending;
  if (!state || state.status !== "pending" || !pending || pending.view.id !== promptId) {
    throw new HttpError(409, "这个输入已经过期了，刷新一下");
  }
  if (pending.view.type === "select" && !pending.view.options.some((option) => option.id === value)) {
    throw new HttpError(400, "没有这个选项");
  }
  state.pending = undefined;
  state.prompt = null;
  recordOAuthAudit(context.database, "provider_oauth_prompt_answered", "pending", "", state);
  pending.resolve(value);
  // 让 SDK 有机会推进到下一步（下一个输入、链接或完成），网页拿到的状态更新鲜。
  await new Promise((resolve) => setTimeout(resolve, 0));
  return await providerStatusResponse(context, providerId, false);
}

export function markLoginFailed(db: RunnerDatabase, state: LoginState, error: unknown): void {
  if (state.status === "authenticated") return;
  state.status = "error";
  const diagnostic = state.abortReason ? undefined : diagnosePiOAuthFailure(error, state.phase);
  const failure = publicLoginFailure(state, diagnostic);
  state.error = failure.code;
  state.message = failure.message;
  recordOAuthAudit(
    db,
    state.abortReason === "restarted" || state.abortReason === "logout"
      ? "provider_oauth_cancelled"
      : "provider_oauth_failed",
    state.abortReason === "restarted" || state.abortReason === "logout" ? "cancelled" : "failed",
    failure.code,
    state,
    diagnostic
  );
}

export function clearLoginTimeout(state: LoginState): void {
  if (state.timeout) clearTimeout(state.timeout);
  state.timeout = undefined;
}

async function waitBounded(promise: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([promise, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
  if (timer) clearTimeout(timer);
}
