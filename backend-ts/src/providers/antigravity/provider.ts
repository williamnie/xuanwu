import { homedir } from "node:os";
import type { ProviderRuntimeConfig } from "../../config/env.ts";
import type {
  ApprovalDecision,
  ExecutorCapability,
  ExecutorProvider,
  InterruptInput,
  ProviderEvent,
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
import type { ContinuationCapability, SessionTarget } from "../../app/sessionContinuationTypes.ts";
import { bt } from "../../i18n/text.ts";
import { cleanString, objectValue } from "../../util/values.ts";
import { AcpTransport } from "./acpTransport.ts";
import { AgyApprovalBroker, PROVIDER } from "./permissions.ts";
import { answerAgyPermission, assertAgyPolicyEnforceable, executeAgyPrompt, handleAgyNotification, type AgyExecuteInput, type AgyInvocationHost } from "./providerInvocation.ts";
import { findAgyWindow, lastAgyModel, sayInAgyWindow, type AgyWindowOptions } from "./openWindow.ts";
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
  window?: AgyWindowOptions;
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
  /** 回主人自己会话的，一句一个进程。 */
  private readonly single = new Set<AcpTransport>();
  private stopped = false;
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

  /** ACP 的执行请求会等到整轮结束。拿到原生会话编号就交给工作台，授权和结果继续走事件。 */
  createNativeSession({ cwd, prompt, model, onEvent }: { cwd: string; prompt: string; model?: string; onEvent(event: ProviderEvent): void }): Promise<SessionCreateResult> {
    return new Promise((resolve, reject) => {
      void this.execute({ cwd, prompt, model, onEvent(event) {
        if (event.type === "provider.session_started" && event.session) {
          const { sessionId, turnId } = event.session;
          resolve({ id: `${PROVIDER}:${sessionId}`, provider: PROVIDER, provider_session_id: sessionId, thread_id: sessionId, provider_turn_id: turnId, turn_id: turnId });
        }
        onEvent(event);
      } }, "", true).catch(reject);
    });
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

  /** 主人自己的会话现在怎么送：窗口开着就只能进那个窗口。 */
  async inspectExternalSession({ session_id: id }: SessionTarget): Promise<ContinuationCapability> {
    if (this.active.has(id)) return { can_reply: true, delivery: "resume", busy: true };
    const window = await findAgyWindow(this.options.home, id, this.options.window);
    if (!window.open) return { can_reply: true, delivery: "resume", busy: false };
    if (window.pane) return { can_reply: true, delivery: "live", busy: window.pane.busy };
    return { can_reply: false, held_by: "terminal", reason: bt("b.providers.antigravity.window.held") };
  }

  async sendExternalSessionMessage(input: SessionMessageInput): Promise<SessionMessageResult> {
    const id = cleanString(input.sessionId), window = await findAgyWindow(this.options.home, id, this.options.window);
    if (!window.open) return await this.sendSessionMessage({ ...input, policy: undefined, sandbox: undefined, approvalPolicy: undefined });
    if (!window.pane) throw new Error(bt("b.providers.antigravity.window.held"));
    if (input.model || input.reasoningEffort) throw new Error(bt("b.providers.antigravity.window.settings"));
    const text = cleanString(input.prompt);
    if (!text || text.startsWith("/") || /[\x00-\x08\x0b-\x1f\x7f]/.test(text)) throw new Error(bt("b.providers.claude.herdrProvider.3"));
    await sayInAgyWindow({ home: this.options.home, id, text, pane: window.pane, options: this.options.window ?? {}, timeoutMs: this.config.timeoutMs > 0 ? this.config.timeoutMs : 30 * 60_000, stopped: () => this.stopped, emit: input.onEvent });
    return { provider: PROVIDER, provider_session_id: id, sessionId: id, turn_id: "" };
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
    active.cancel();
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
    return [this.main, ...this.single].flatMap((one, i) => one?.processLease(i ? `antigravity:acp:reply-${i}` : "antigravity:acp") ?? []);
  }

  async stop(): Promise<void> {
    this.approvals.rejectAll("Antigravity provider stopped while approval was pending");
    for (const active of this.active.values()) {
      active.interrupted = true;
      active.interruptReason = "Antigravity provider stopped";
    }
    this.stopped = true;
    await Promise.all([this.main, ...this.single].map((one) => one?.stop()));
    this.main = undefined;
  }

  private async execute(input: AgyExecuteInput, resume = "", native = false): Promise<ProviderRunResult> {
    this.assertReady();
    if (!native) {
      assertAgyPolicyEnforceable(this.invocationHost(), input);
      return await executeAgyPrompt(this.invocationHost(), await this.transport(), input, resume);
    }
    // agy 进程载入过一段会话就不再看硬盘，主人之后在终端里又聊的它不知道，关掉重载也没用（1.6.4 实测）。一句一个进程，每次都是最新的。
    const transport = this.wire(this.createTransport("main"));
    this.single.add(transport);
    try {
      return await executeAgyPrompt(this.invocationHost(), transport, { ...input, keepModel: resume ? lastAgyModel(this.options.home, resume) : undefined }, resume);
    } finally {
      this.single.delete(transport);
      await transport.stop().catch(() => undefined);
    }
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
      this.main = this.wire(this.createTransport("main"));
    }
    await this.main.ensureStarted();
    return this.main;
  }

  private wire(transport: AcpTransport): AcpTransport {
    transport.onNotification((message) => handleAgyNotification(this.active, message));
    transport.setRequestHandler((request) => answerAgyPermission(this.active, this.approvals, request));
    return transport;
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
