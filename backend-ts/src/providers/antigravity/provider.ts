import { homedir } from "node:os";
import type { ProviderRuntimeConfig } from "../../config/env.ts";
import type {
  ApprovalDecision,
  ExecutorCapability,
  ExecutorProvider,
  InterruptInput,
  ProviderRecoveryInput,
  ProviderRunInput,
  ProviderRunResult,
  ProviderRuntimeStatus,
  SessionCreateInput,
  SessionCreateResult,
  SessionListInput,
  SessionListResult,
  SessionMessageInput,
  SessionMessageResult,
  SessionReadInput
} from "../types.ts";
import { cleanString, objectValue } from "../../util/values.ts";
import { AcpTransport } from "./acpTransport.ts";
import { AgyApprovalBroker, PROVIDER } from "./permissions.ts";
import { answerAgyPermission, assertAgyPolicyEnforceable, executeAgyPrompt, handleAgyNotification, type AgyExecuteInput, type AgyInvocationHost } from "./providerInvocation.ts";
import { agyModelCatalog, isMissingSession, listAgySessions, replayAgySession, type ActiveInvocation, type AgyModelInfo } from "./providerSupport.ts";
import { antigravityAcpArgs, antigravityAppDataDir, antigravityDataMode, antigravityToolPermission, DEFAULT_ANTIGRAVITY_COMMAND, ensureAntigravitySettings, probeAntigravityRuntime } from "./runtime.ts";
import { publicAgySessionDetail, publicAgySessionSummary, type AgySessionInfo } from "./sessionHistory.ts";
import { normalizeLimit } from "../qoder/providerModel.ts";

export type AntigravityExecutorProviderOptions = {
  approvalTimeoutMs?: number;
  /** 测试注入：替换 `agy acp` 进程。 */
  transportFactory?: (role: "main" | "reader") => AcpTransport;
  /** 中断后等待 prompt 收口的上限，超时后本地按中断结束。 */
  cancelGraceMs?: number;
  /** 测试注入：读取 ~/.gemini 的 home 目录。 */
  home?: string;
  skipSettingsWrite?: boolean;
};

/**
 * Antigravity CLI 执行器：一个常驻 `agy acp` 进程承载全部会话（会话 cwd 各自指定），
 * 历史回放用独立短命进程。审批、中断与用量都走 ACP 原生协议。
 * 默认与用户共用 agy 目录（会话互通）；配置 appDataDir 才进隔离 strict 模式。
 */
export class AntigravityExecutorProvider implements ExecutorProvider {
  readonly id = PROVIDER;
  readonly capabilities: readonly ExecutorCapability[] = ["issue_execution", "sessions", "resume_session", "interrupt", "approvals", "model_list"];
  readonly interruptScope = "session" as const;
  private main?: AcpTransport;
  private readonly active = new Map<string, ActiveInvocation>();
  private readonly approvals: AgyApprovalBroker;
  private models: AgyModelInfo[] = [];
  private thoughtLevels: string[] = [];
  private currentModel = "";

  constructor(private readonly config: ProviderRuntimeConfig, private readonly options: AntigravityExecutorProviderOptions = {}) {
    this.approvals = new AgyApprovalBroker(options.approvalTimeoutMs);
  }

  async run(input: ProviderRunInput): Promise<ProviderRunResult> {
    return await this.execute(input);
  }

  async recover(input: ProviderRecoveryInput): Promise<ProviderRunResult> {
    const sessionId = cleanString(input.session.sessionId);
    if (!sessionId) return await this.execute({ ...input, prompt: input.freshSessionPrompt || input.prompt });
    try {
      return await this.execute(input, sessionId);
    } catch (error) {
      if (!isMissingSession(error) || !cleanString(input.freshSessionPrompt)) throw error;
      return await this.execute({ ...input, prompt: input.freshSessionPrompt! });
    }
  }

  async createSession(input: SessionCreateInput): Promise<SessionCreateResult> {
    const prompt = cleanString(input.prompt);
    if (!prompt) throw new Error("Antigravity session creation requires a prompt");
    const session = (await this.execute({ ...input, prompt })).session!;
    return {
      id: `${PROVIDER}:${session.sessionId}`,
      provider: PROVIDER,
      provider_session_id: session.sessionId,
      provider_turn_id: session.turnId,
      thread_id: session.sessionId,
      turn_id: session.turnId
    };
  }

  async sendSessionMessage(input: SessionMessageInput): Promise<SessionMessageResult> {
    const sessionId = cleanString(input.sessionId);
    if (!sessionId) throw new Error("Antigravity resume requires a session id");
    if (cleanString(input.mode) === "steer") throw new Error('provider "antigravity" does not support live steer; interrupt or resume the session instead');
    const prompt = cleanString(input.prompt);
    if (!prompt) throw new Error("Antigravity session message prompt is required");
    const cwd = cleanString(input.cwd) || (await this.findSession(sessionId))?.cwd || cleanString(this.config.cwd) || homedir();
    // 没另外指定策略的，是主人接着自己的会话说话：能做什么照他自己 agy 的设置，它来问的仍转给主人点。
    const native = !input.policy && !input.sandbox && !input.approvalPolicy;
    const result = await this.execute({ ...input, cwd, prompt }, sessionId, native);
    const session = result.session!;
    return { provider: PROVIDER, provider_session_id: session.sessionId, sessionId: session.sessionId, turn_id: session.turnId ?? result.runId };
  }

  async listSessions(input: SessionListInput = {}): Promise<SessionListResult> {
    this.assertReady();
    const limit = normalizeLimit(input.limit);
    const offset = /^\d+$/.test(cleanString(input.cursor)) ? Number(input.cursor) : 0;
    const sessions = await listAgySessions(await this.transport(), cleanString(input.cwd));
    return {
      data: sessions.slice(offset, offset + limit).map((info) => publicAgySessionSummary(info, this.active.has(info.sessionId))),
      nextCursor: offset + limit < sessions.length ? String(offset + limit) : ""
    };
  }

  async readSession(sessionId: string, input: SessionReadInput = {}): Promise<Record<string, unknown>> {
    this.assertReady();
    const id = cleanString(sessionId);
    if (!id) throw new Error("Antigravity session id is required");
    const info = await this.findSession(id);
    const running = this.active.has(id);
    if (input.includeTurns === false) {
      if (!info) throw new Error(`Antigravity session ${id} was not found`);
      return publicAgySessionDetail(id, info, [], { running });
    }
    const replay = await replayAgySession(this.createTransport("reader"), id, info?.cwd || cleanString(this.config.cwd) || homedir());
    if (!info && replay.updates.length === 0) throw new Error(`Antigravity session ${id} was not found`);
    const status = this.runtimeStatus();
    // 回放只有已结束的工具，静默核对还要知道有没有命令在跑。
    const executing = [...this.active.get(id)?.tools.values() ?? []].some(tool => tool.call.kind === "execute");
    // session/load 报的是进程默认模型而非该会话实际所用模型，不当作会话模型展示。
    return publicAgySessionDetail(id, info, replay.updates, {
      running,
      truncated: replay.truncated,
      extensions: { ...(executing ? { running_command: true } : {}), provider_version: status.version, transport: "acp", app_data_dir: antigravityAppDataDir(this.config) }
    });
  }

  async interrupt(input: InterruptInput): Promise<void> {
    const active = this.active.get(cleanString(input.session.sessionId));
    if (!active) throw new Error(`Antigravity session ${input.session.sessionId} is not active`);
    active.interrupted = true;
    active.interruptReason = cleanString(input.reason) || "Antigravity session interrupted by host";
    this.approvals.rejectInvocation(active.invocationRef, "Antigravity invocation interrupted while approval was pending");
    this.main?.notify("session/cancel", { sessionId: active.sessionId });
    const timer = setTimeout(() => active.forceInterrupt?.(), this.options.cancelGraceMs ?? 15_000);
    timer.unref?.();
  }

  async listModels(): Promise<unknown> {
    this.assertReady();
    if (this.models.length === 0) {
      const transport = await this.transport();
      // 空会话不会出现在 session/list 里，可安全用来读模型目录。
      this.rememberModels(objectValue(await transport.request("session/new", { cwd: cleanString(this.config.cwd) || homedir(), mcpServers: [] })));
    }
    const efforts = this.thoughtLevels.map((reasoningEffort) => ({ reasoningEffort }));
    return this.models.map((model) => ({
      displayName: model.name || model.id,
      id: model.id,
      model: model.id,
      isDefault: model.id === this.currentModel,
      source: "antigravity_acp",
      verified: true,
      supportedReasoningEfforts: efforts
    }));
  }

  async resolveApproval(requestId: string, decision: ApprovalDecision): Promise<void> {
    await this.approvals.resolveApproval(requestId, decision);
  }

  runtimeStatus(): ProviderRuntimeStatus {
    const status = probeAntigravityRuntime(this.config, this.active.size, this.options.home).status;
    const acpVersion = this.main?.agentVersion;
    if (acpVersion) status.platform_profile = { ...(status.platform_profile ?? {}), acp_version: acpVersion };
    return status;
  }

  processLeases() {
    const lease = this.main?.processLease("antigravity:acp");
    return lease ? [lease] : [];
  }

  async stop(): Promise<void> {
    this.approvals.rejectAll("Antigravity provider stopped while approval was pending");
    for (const active of this.active.values()) {
      active.interrupted = true;
      active.interruptReason = "Antigravity provider stopped";
    }
    await this.main?.stop();
    this.main = undefined;
  }

  private async execute(input: AgyExecuteInput, resume = "", native = false): Promise<ProviderRunResult> {
    this.assertReady();
    if (!native) assertAgyPolicyEnforceable(this.invocationHost(), input);
    const transport = await this.transport();
    return await executeAgyPrompt(this.invocationHost(), transport, input, resume);
  }

  private invocationHost(): AgyInvocationHost {
    return {
      active: this.active,
      approvals: this.approvals,
      defaultModel: cleanString(this.config.model),
      inactivityMs: this.config.timeoutMs > 0 ? this.config.timeoutMs : 30 * 60_000,
      toolPermission: () => antigravityToolPermission(antigravityDataMode(this.config), this.options.home),
      thoughtLevels: () => this.thoughtLevels,
      rememberModels: (result) => this.rememberModels(result)
    };
  }

  private rememberModels(result: Record<string, unknown>): void {
    const catalog = agyModelCatalog(result);
    if (catalog.models.length > 0) this.models = catalog.models;
    if (catalog.thoughtLevels.length > 0) this.thoughtLevels = catalog.thoughtLevels;
    this.currentModel = catalog.current || this.currentModel;
  }

  private async transport(): Promise<AcpTransport> {
    if (!this.main) {
      this.main = this.createTransport("main");
      this.main.onNotification((message) => handleAgyNotification(this.active, message));
      this.main.setRequestHandler((request) => answerAgyPermission(this.active, this.approvals, request));
    }
    await this.main.ensureStarted();
    return this.main;
  }

  private createTransport(role: "main" | "reader"): AcpTransport {
    if (this.options.transportFactory) return this.options.transportFactory(role);
    const mode = antigravityDataMode(this.config);
    // 只在隔离目录里改设置；共用模式绝不碰用户自己的 agy 设置。
    if (mode.isolated && !this.options.skipSettingsWrite) ensureAntigravitySettings(mode.appDataDir, this.options.home);
    return new AcpTransport({
      args: antigravityAcpArgs(mode),
      command: cleanString(this.config.command) || DEFAULT_ANTIGRAVITY_COMMAND,
      cwd: homedir(),
      env: this.config.env,
      label: role === "main" ? "agy acp" : "agy acp (history reader)"
    });
  }

  private async findSession(sessionId: string): Promise<AgySessionInfo | undefined> {
    return (await listAgySessions(await this.transport())).find((info) => info.sessionId === sessionId);
  }

  private assertReady(): void {
    const status = this.runtimeStatus();
    if (!status.ready) throw new Error(status.reason || "Antigravity CLI is unavailable");
  }
}
