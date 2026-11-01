// 通用订阅登录（TD-8 A3）：`/api/pi/oauth/:provider/login|status|logout|respond`，`:provider` 必须是 Pi SDK 报告支持 OAuth 的。
//
// 流程沿用朱雀 models.ts：SDK 要展示链接或设备码时记进登录会话的 events；要用户输入（授权码、粘贴回调 URL、选登录方式）时挂起，
// 等网页经 respond 提交。用户输入只经过内存交给 SDK，不进日志、审计和响应。
// 旧的 `/api/pi/oauth/openai-codex/*` 就是 `:provider = openai-codex` 的同一路由；响应里额外带旧字段（pi_oauth、codex_login 等），
// 并且不带 `interactive: true` 时 select 自动选默认项（旧网页不会回答 select）。
import type { AuthEvent, AuthInteraction, AuthPrompt, Credential } from "@earendil-works/pi-ai";
import type { RunnerDatabase } from "../../db/database.ts";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";
import { diagnosePiOAuthFailure } from "./piOAuthDiagnostics.ts";
import type { LoginState, PiOAuthContext, PiOAuthPromptView, PiOAuthRuntime } from "./piOAuthApi.model.ts";
import {
  DEFAULT_OAUTH_LOGIN_TIMEOUT_MS,
  OPENAI_CODEX_PROVIDER,
  cancelPendingLogin,
  completeLogin,
  loginKey,
  loginStates,
  oauthRuntimeFor,
  pendingState,
  publicLoginFailure,
  recordOAuthAudit,
  withRunnerOAuthOriginator
} from "./piOAuthApi.recordOAuthAudit.ts";
import { listOAuthProviders, logoutProvider, providerStatusResponse, requireOAuthProvider } from "./piOAuthApi.status.ts";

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
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(provider)) throw new HttpError(400, "provider 不合法");
  return provider;
}

async function optionalJsonBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.trim() === "") return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new HttpError(400, "请求体必须是 JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, "请求体必须是 JSON 对象");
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
    throw new HttpError(502, state.message || `${provider.name} 登录初始化失败，请重试`);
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
