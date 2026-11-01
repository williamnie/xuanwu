import { type CredentialSource } from "../../pi/runtime/piModelRuntime.ts";
import type { AuthEvent, AuthInteraction, AuthType, Credential, OAuthAuthInfo, OAuthCredentials, OAuthPrompt, Provider } from "@earendil-works/pi-ai";
import type { RunnerDatabase } from "../../db/database.ts";
import { type PiOAuthPhase } from "./piOAuthDiagnostics.ts";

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
