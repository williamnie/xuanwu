import { CodexLoginError } from "../../pi/runtime/codexLoginCredentials.ts";
import { realpathSync } from "node:fs";
import { CodexAdapter } from "./adapter.ts";
import { providerSessionStartedEvent } from "../core/sessionLifecycle.ts";
import type { ExecutorProvider, ApprovalDecision, InterruptInput, ProviderRecoveryInput, ProviderRunInput, ProviderRunResult, SessionCreateInput, SessionCreateResult, SessionListInput, SessionListResult, SessionMessageInput, SessionMessageResult, ProviderEvent } from "../types.ts";
import type { ThreadSummary } from "./adapter.ts";
import { CodexStdioJsonRpcTransport, type CodexProcessLease } from "./jsonRpc.ts";
import { recoverCodexRolloutExecEvents } from "./rolloutExecRecovery.ts";
import { publicCodexSessionDetail, publicCodexSessionSummary } from "./sessionHistory.ts";
import { CodexThreadNaming, type CodexThreadTitleGenerator } from "./threadNaming.ts";
import { PROVIDER_CODEX, CodexIssueAdapter, DEFAULT_DEVELOPER_INSTRUCTIONS, CodexEventSource, CodexRuntimeControl } from "./providerModel.ts";
import { turnStartedEvent, runID, sessionRef, createResult } from "./providerEvents.ts";
import { nativePolicyString, codexUserInputs, threadOptions, turnOptions, sameThreadEvent, providerEventItemID, terminalCodexEvent } from "./providerOptions.ts";
import { bt } from "../../i18n/text.ts";

export class CodexExecutorProvider implements ExecutorProvider {
  private accountRefresh?: Promise<void>;
  readonly codexCredentialHome?: string;
  /** 玄武配置的 codex 可执行文件与环境，供 `codex queue` 往桌面 App 开着的会话里排消息。 */
  readonly codexCli?: { path: string; env: Record<string, string> };
  private readonly threadNaming: CodexThreadNaming;
  readonly capabilities = ["issue_execution", "sessions", "resume_session", "interrupt", "approvals", "model_list"] as const;
  readonly id = PROVIDER_CODEX;
  readonly interruptScope = "turn" as const;
  constructor(
    private readonly adapter: CodexIssueAdapter,
    private readonly developerInstructions = DEFAULT_DEVELOPER_INSTRUCTIONS,
    private readonly eventSource?: CodexEventSource,
    private readonly runtimeControl?: CodexRuntimeControl,
    generateTitle?: CodexThreadTitleGenerator,
    credentialHome?: string,
    codexCli?: { path: string; env: Record<string, string> }
  ) {
    this.codexCredentialHome = credentialHome;
    this.codexCli = codexCli;
    this.threadNaming = new CodexThreadNaming(adapter, {
      generate: generateTitle,
      acquire: (owner) => this.acquire(owner),
      subscribe: eventSource ? (handler) => eventSource.subscribe(handler) : undefined
    });
  }

  async refreshCodexLogin(): Promise<void> {
    if (!this.adapter.refreshAccount) throw new CodexLoginError("codex_account_unavailable");
    this.accountRefresh ??= this.adapter.refreshAccount().catch(error => {
      const text = error instanceof Error ? error.message : "";
      throw new CodexLoginError(/method not found|unknown method|not supported|-32601/i.test(text)
        ? "codex_account_unavailable" : text === "codex_login_unsupported" ? text : "codex_login_refresh_failed");
    });
    const pending = this.accountRefresh;
    try { await pending; } finally { if (this.accountRefresh === pending) this.accountRefresh = undefined; }
  }

  async run(input: ProviderRunInput): Promise<ProviderRunResult> {
    const lease = this.acquire(`project:${input.projectId}:issue:${input.issueId}:run`);
    let forwarding: ReturnType<CodexExecutorProvider["forwardRunEvents"]>;
    try {
      const initialized = await this.adapter.initialize();
      const thread = await this.adapter.startThread({
        cwd: input.cwd,
        model: input.model,
        reasoningEffort: input.reasoningEffort,
        serviceTier: input.serviceTier,
        approvalPolicy: nativePolicyString(input, "approvalPolicy", input.approvalPolicy),
        sandbox: nativePolicyString(input, "sandbox", input.sandbox),
        developerInstructions: this.developerInstructions,
        threadSource: "subagent"
      });
      lease.bind(thread.provider_session_id);
      input.onEvent?.(providerSessionStartedEvent(this.id, thread.provider_session_id, {
        method: "thread/started",
        metadata: { protocol_version: initialized.protocolVersion, model: typeof thread.model === "string" ? thread.model : undefined }
      }));
      const hasName = typeof thread.name === "string" && thread.name.trim() !== "";
      if (!hasName) {
        await this.nameThread(thread.provider_session_id, input.issueId);
        thread.name = `Issue #${input.issueId}`;
      }
      forwarding = this.forwardRunEvents(input, thread, () => lease.release());
      const turn = await this.adapter.startTurn(thread.provider_session_id, codexUserInputs(input), {
        model: input.model,
        reasoningEffort: input.reasoningEffort,
        serviceTier: input.serviceTier,
        approvalPolicy: nativePolicyString(input, "approvalPolicy", input.approvalPolicy),
        sandbox: nativePolicyString(input, "sandbox", input.sandbox)
      });
      lease.bind(turn.provider_session_id, turn.turn_id);
      forwarding?.bind(turn.turn_id);
      input.onEvent?.(turnStartedEvent(turn, input, initialized));
      if (!hasName) this.threadNaming.schedule({ ...input, thread });
      return { runId: runID(turn), session: sessionRef(turn) };
    } catch (error) {
      forwarding?.stop();
      lease.release();
      throw error;
    }
  }

  async listSessions(input: SessionListInput = {}): Promise<SessionListResult> {
    await this.adapter.initialize();
    const result = await this.adapter.listThreads(input);
    return { ...result, data: result.data.map(publicCodexSessionSummary) };
  }

  async readSession(sessionId: string, input: { includeTurns?: boolean } = {}) {
    await this.adapter.initialize();
    return publicCodexSessionDetail(await this.adapter.readThread(sessionId.trim(), {
      includeTurns: input.includeTurns !== false
    }));
  }

  async listSessionTurns(sessionId: string, input: Parameters<CodexAdapter["listThreadTurns"]>[1] = {}) {
    await this.adapter.initialize();
    return this.adapter.listThreadTurns(sessionId.trim(), input);
  }

  createSession(input: SessionCreateInput): Promise<SessionCreateResult> {
    return this.createThread(input);
  }

  /** 主人直聊也要接到第一轮的授权和结果，不带派单用的指令。 */
  async createNativeSession({ cwd, prompt, model, reasoningEffort, serviceTier, onEvent }: {
    cwd: string; prompt: string; model?: string; reasoningEffort?: string; serviceTier?: string; onEvent(event: ProviderEvent): void;
  }): Promise<SessionCreateResult> {
    if (!prompt.trim()) throw new Error("请先写一句话");
    return this.createThread({ cwd, model, prompt, reasoningEffort, serviceTier, sandbox: "workspace-write", approvalPolicy: "on-request" }, onEvent);
  }

  private async createThread(input: SessionCreateInput, nativeEvents?: (event: ProviderEvent) => void): Promise<SessionCreateResult> {
    const lease = this.acquire(`project:${input.projectId ?? "manual"}:session:create`);
    let forwarding: ReturnType<CodexExecutorProvider["forwardRunEvents"]>;
    try {
      await this.adapter.initialize();
      const thread = await this.adapter.startThread({ ...threadOptions(input, nativeEvents ? "" : this.developerInstructions), threadSource: "user" });
      lease.bind(thread.provider_session_id);
      const title = input.title?.trim();
      if (title) await this.adapter.setThreadName(thread.provider_session_id, title);
      const result = createResult(thread.provider_session_id);
      if (input.prompt?.trim()) {
        if (nativeEvents) forwarding = this.forwardRunEvents({ onEvent: nativeEvents }, thread, () => lease.release(), true);
        const turn = await this.adapter.startTurn(thread.provider_session_id, codexUserInputs(input), turnOptions(input));
        lease.bind(turn.provider_session_id, turn.turn_id);
        nativeEvents?.(providerSessionStartedEvent(this.id, thread.provider_session_id, { method: "thread/started", turnId: turn.turn_id }));
        forwarding?.bind(turn.turn_id);
        result.turn_id = turn.turn_id;
        result.provider_turn_id = turn.turn_id;
        if (!nativeEvents && !title && !thread.name) this.threadNaming.schedule({ ...input, prompt: input.prompt, thread });
      } else {
        lease.release();
      }
      return result;
    } catch (error) {
      forwarding?.stop();
      lease.release();
      throw error;
    }
  }

  async sendSessionMessage(input: SessionMessageInput): Promise<SessionMessageResult> {
    const threadID = input.sessionId.trim();
    const lease = this.acquire(`session:${threadID}:message`);
    lease.bind(threadID, input.turnId);
    let forwarding: ReturnType<CodexExecutorProvider["forwardRunEvents"]>;
    try {
      await this.adapter.initialize();
      if (input.mode?.trim() === "steer") {
        const turnID = input.turnId?.trim() ?? "";
        if (turnID === "") throw new Error(bt("b.providers.codex.provider.1"));
        const turn = await this.adapter.steerTurn(threadID, turnID, codexUserInputs(input));
        lease.bind(turn.provider_session_id, turn.turn_id);
        return turn;
      }
      const session = await this.adapter.resumeThread(threadID);
      if (session.provider_session_id && session.provider_session_id !== threadID) throw new Error("接回的不是原会话，这句话没有发送");
      lease.bind(threadID);
      if (input.onEvent) forwarding = this.forwardRunEvents(input, session, () => lease.release(), !input.policy);
      const turn = await this.adapter.startTurn(threadID, codexUserInputs(input), turnOptions(input));
      lease.bind(turn.provider_session_id, turn.turn_id);
      forwarding?.bind(turn.turn_id);
      if (!session.name) this.threadNaming.schedule({ ...input, prompt: input.prompt ?? "", thread: session });
      return turn;
    } catch (error) {
      forwarding?.stop();
      lease.release();
      throw error;
    }
  }

  async recover(input: ProviderRecoveryInput): Promise<ProviderRunResult> {
    const lease = this.acquire(`project:${input.projectId}:issue:${input.issueId}:recovery`);
    let forwarding: ReturnType<CodexExecutorProvider["forwardRunEvents"]>;
    try {
      const initialized = await this.adapter.initialize();
      if (input.requireExistingSession) {
        if (input.session.provider !== this.id) throw new Error("Codex strict recovery provider does not match");
        this.assertOriginalThread(input, await this.adapter.readThread(input.session.sessionId, { includeTurns: false }));
      }
      const session = await this.adapter.resumeThread(input.session.sessionId);
      if (input.requireExistingSession) this.assertOriginalThread(input, session);
      const threadID = session.provider_session_id || input.session.sessionId;
      lease.bind(threadID);
      input.onEvent?.(providerSessionStartedEvent(this.id, threadID, {
        method: "thread/resumed",
        metadata: { protocol_version: initialized.protocolVersion, model: typeof session.model === "string" ? session.model : undefined }
      }));
      forwarding = this.forwardRunEvents(input, session, () => lease.release());
      await input.beforeContinuation?.();
      const turn = await this.adapter.startTurn(threadID, codexUserInputs(input), {
        model: input.model,
        reasoningEffort: input.reasoningEffort,
        serviceTier: input.serviceTier,
        approvalPolicy: nativePolicyString(input, "approvalPolicy", input.approvalPolicy),
        sandbox: nativePolicyString(input, "sandbox", input.sandbox)
      });
      lease.bind(turn.provider_session_id, turn.turn_id);
      forwarding?.bind(turn.turn_id);
      input.onEvent?.(turnStartedEvent(turn, input, initialized));
      return { runId: runID(turn), session: sessionRef(turn) };
    } catch (error) {
      forwarding?.stop();
      lease.release();
      throw error;
    }
  }

  private assertOriginalThread(input: ProviderRecoveryInput, thread: ThreadSummary): void {
    if (thread.provider_session_id !== input.session.sessionId || thread.ephemeral) throw new Error("Codex strict recovery thread does not match");
    let same = false;
    if (typeof thread.cwd === "string") {
      try { same = realpathSync(thread.cwd) === realpathSync(input.cwd); } catch { /* 原目录已不可核对。 */ }
    }
    if (!same) throw new Error("Codex strict recovery cwd does not match");
    const state = typeof thread.status === "object" && thread.status ? (thread.status as { type?: string }).type : thread.status;
    if (state !== "idle" && state !== "notLoaded") throw new Error("Codex author session is busy or its status is unknown");
  }

  async listModels(): Promise<unknown> {
    await this.adapter.initialize();
    return await this.adapter.listModels();
  }

  async resolveApproval(requestId: string, decision: ApprovalDecision): Promise<void> {
    if (!this.adapter.resolveApproval) throw new Error(bt("b.providers.codex.provider.2"));
    await this.adapter.resolveApproval(requestId, decision);
  }

  async interrupt(input: InterruptInput): Promise<void> {
    await this.adapter.initialize();
    const threadID = input.session.sessionId.trim();
    const turnID = input.session.turnId?.trim() ?? "";
    if (threadID === "" || turnID === "") throw new Error("codex interrupt requires thread and turn ids");
    await this.adapter.interruptTurn(threadID, turnID);
    this.runtimeControl?.releaseSession(threadID, turnID);
  }

  /** 结束这段对话里还在跑的命令。只有新玄武叫停时用，原来的打断流程不变。 */
  async cleanTerminals(sessionId: string): Promise<void> { await this.adapter.cleanTerminals?.(sessionId); }

  async stop(): Promise<void> {
    this.threadNaming.stop();
    await this.runtimeControl?.stop();
  }

  runtimeSnapshot(): ReturnType<CodexStdioJsonRpcTransport["runtimeSnapshot"]> | undefined {
    return this.runtimeControl?.runtimeSnapshot();
  }

  private acquire(owner: string): CodexProcessLease {
    return this.runtimeControl?.acquire(owner) ?? { bind: () => {}, release: () => {} };
  }

  private async nameThread(threadID: string, issueID: number): Promise<void> {
    if (threadID === "") return;
    await this.adapter.setThreadName(threadID, `Issue #${issueID}`);
  }

  private forwardRunEvents(input: Pick<ProviderRunInput, "onEvent">, thread: ThreadSummary, release: () => void, direct = false) {
    if (!this.eventSource) return;
    const threadID = thread.provider_session_id;
    let retry: CodexProcessLease | undefined;
    const stop = () => { unsubscribe(); retry?.release(); };
    let terminalPending = false;
    const observedItemIDs = new Set<string>();
    let turnID = "";
    // turn/start 响应前也可能收到通知；按返回的 turn ID 过滤后再转发。
    const pending: ProviderEvent[] = [];
    const forward = (event: ProviderEvent) => {
      if (terminalPending || (event.session?.turnId && event.session.turnId !== turnID)) return;
      // RPC 层收到 error 就释放了进程。直聊遇到 Codex 自己在重试时，要继续等原轮次的授权与结果。
      if (direct && event.type === "error" && event.runEvent?.retryable) {
        retry?.release();
        retry = this.acquire(`session:${threadID}:retry`);
        retry.bind(threadID, turnID);
        return;
      }
      const itemID = providerEventItemID(event);
      if (itemID !== "") observedItemIDs.add(itemID);
      if (terminalCodexEvent(event)) {
        terminalPending = true;
        stop();
        void this.recoverTerminalExecEvents(thread, event, observedItemIDs)
          .then((events) => {
            for (const recovered of events) input.onEvent?.(recovered);
          })
          .finally(() => {
            input.onEvent?.(event);
            release();
          });
        return;
      }
      input.onEvent?.(event);
    };
    const unsubscribe = this.eventSource.subscribe(event => {
      if (!sameThreadEvent(event, threadID)) return;
      if (turnID) forward(event);
      else pending.push(event);
    });
    return {
      stop,
      bind(id: string) {
        turnID = id;
        for (const event of pending) forward(event);
        pending.length = 0;
      }
    };
  }

  private async recoverTerminalExecEvents(
    thread: ThreadSummary,
    terminal: ProviderEvent,
    observedItemIDs: ReadonlySet<string>
  ): Promise<ProviderEvent[]> {
    try {
      const recovered = await recoverCodexRolloutExecEvents(thread, terminal.session?.turnId ?? "");
      return recovered.filter((event) => {
        const id = providerEventItemID(event);
        return id === "" || !observedItemIDs.has(id);
      });
    } catch {
      // Recovery is best-effort; the original terminal event must always win.
      return [];
    }
  }
}

export { type CodexEventHandler, type CodexAppEventSink } from "./providerModel.ts";
export { createCodexExecutorProvider } from "./providerEvents.ts";
