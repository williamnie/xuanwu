import { asProviderId } from "../types.ts";
import { statSync } from "node:fs";
import { getSessionInfo, getSessionMessages, listSessions } from "@anthropic-ai/claude-agent-sdk";
import type { ProviderRuntimeConfig } from "../../config/env.ts";
import { cleanString } from "../../util/values.ts";
import { ProviderInterruptedError, type ExecutorProvider, type ProviderEvent, type ProviderRunInput, type ProviderRecoveryInput, type SessionCreateInput, type SessionCreateResult, type SessionMessageInput, type SessionListInput, type SessionReadInput, type InterruptInput, type ApprovalDecision, type ProviderRuntimeStatus } from "../types.ts";
import { publicClaudeSessionDetail, publicClaudeSessionSummary, readBoundedClaudeSessionHistory } from "./sessionHistory.ts";
import { HerdrHooks } from "./herdrHooks.ts";
import { HerdrTerminalRuntime, type HerdrProviderOptions, type Terminal } from "./herdrTerminals.ts";
import { HerdrRequestError, inspectHerdr, shellQuote } from "./herdrTransport.ts";
import { herdrRequest } from "./herdrTransport.ts";
import { findExternalHerdrPane, herdrSessionSockets, nativeClaudeStop, type ExternalHerdrPane } from "./herdrExternalSessions.ts";
import { claudeExecutionPolicyAdapter } from "./executionPolicy.ts";
import type { ContinuationCapability, SessionTarget } from "../../app/sessionContinuationTypes.ts";
import { bt } from "../../i18n/text.ts";

/** Claude 进程在 SessionStart 之前就退出或卡住：任务未发送，可安全改开新会话。 */
class ClaudeStartupError extends Error {}

/** 原生 TUI：herdr 拥有 PTY，玄武只控制自己创建的 pane。
 * SDK 只用于读取原生历史，不执行 query；不发送 -p/stream-json，不解析 ANSI 判断成功。
 * 中心与远程节点共用本实现；各自的 stateDir 台账使服务重启不打断正在运行的终端。
 */
export class ClaudeHerdrProvider extends HerdrTerminalRuntime implements ExecutorProvider {
  readonly capabilities = ["issue_execution", "sessions", "resume_session", "interrupt", "approvals"] as const;
  readonly interruptScope = "session" as const;
  private readonly reservations = new Set<string>();

  constructor(config: ProviderRuntimeConfig, options: HerdrProviderOptions = {}) { super(config, options); }

  /** 测试与启动流程可等待重启接回完成。 */
  whenAdopted(): Promise<void> { return this.adopting; }

  runtimeStatus(): ProviderRuntimeStatus {
    if (!this.stopped && this.terminals.size === 0) this.probe = (this.options.probe ?? (() => inspectHerdr(this.config)))();
    return { ready: this.probe.ready && !this.stopped, reason: this.probe.reason, version: this.probe.version,
      mode: "herdr", active_sessions: this.terminals.size, api_key_configured: false,
      auth_mode: "local-cli", auth_source: "local_cli", auth_configured: this.probe.ready, executable_ready: this.probe.ready,
      native_terminal: { mode: "herdr", persistent: !!this.store, sessions: [...this.terminals.values()].filter((t) => t.ready).map((t) => ({
        session_id: t.id, pane_id: t.pane, cwd: t.cwd, busy: !!t.turn, adopted: !!t.adopted })) } };
  }

  async run(input: ProviderRunInput) {
    await this.adopting;
    if (input.images?.length) throw new Error(bt("b.providers.claude.herdrProvider.1"));
    const { terminal, turn } = await this.launch(input, "", input.onEvent);
    await turn.done;
    return { runId: `herdr:${terminal.id}:${turn.id}`, session: { provider: this.id, sessionId: terminal.id, turnId: turn.id } };
  }

  async recover(input: ProviderRecoveryInput) {
    await this.adopting;
    if (input.images?.length) throw new Error(bt("b.providers.claude.herdrProvider.1"));
    const { terminal, turn } = await this.submit({ ...input, sessionId: input.session.sessionId }, input.onEvent, input.freshSessionPrompt, input.requireExistingSession);
    await turn.done;
    return { runId: `herdr:${terminal.id}:${turn.id}`, session: { provider: this.id, sessionId: terminal.id, turnId: turn.id } };
  }

  async createSession(input: SessionCreateInput) {
    await this.adopting;
    const { terminal, turn } = await this.launch(input);
    return { id: `claude:${terminal.id}`, provider: this.id, provider_session_id: terminal.id, thread_id: terminal.id, provider_turn_id: turn.id, turn_id: turn.id };
  }

  private nativePolicy(cwd: string, id: string) {
    return claudeExecutionPolicyAdapter.resolvePolicy({ contract: "xw.execution-policy.v1", access: "provider-native-development", approval: "ask-every-side-effect" }, {
      cwd, invocationRef: `external:${id}`, projectId: "", providerId: asProviderId("claude"), providerVersion: this.probe.version, source: "local-user", transport: "herdr"
    });
  }

  /** 与原生续聊共用权限和授权回传，首句直接送到新终端。 */
  async createNativeSession({ cwd, prompt, model, onEvent }: { cwd: string; prompt: string; model?: string; onEvent(event: ProviderEvent): void }): Promise<SessionCreateResult> {
    await this.adopting;
    const id = crypto.randomUUID();
    const { turn } = await this.launch({ cwd, prompt, model, policy: this.nativePolicy(cwd, id) }, "", onEvent, id, true);
    return { id: `claude:${id}`, provider: this.id, provider_session_id: id, thread_id: id, provider_turn_id: turn.id, turn_id: turn.id };
  }

  async sendSessionMessage(input: SessionMessageInput) {
    await this.adopting;
    const { terminal, turn } = await this.submit(input, input.onEvent);
    return { provider: this.id, provider_session_id: terminal.id, sessionId: terminal.id, turn_id: turn.id };
  }

  async inspectExternalSession(target: SessionTarget): Promise<ContinuationCapability> {
    await this.adopting;
    if (!this.probe.ready || this.stopped) return { can_reply: false, reason: bt("b.providers.claude.herdrProvider.2") };
    const owned = this.terminals.get(target.session_id);
    if (owned) return { can_reply: true, delivery: "live", busy: !!owned.turn };
    const pane = await this.externalPane(target.session_id);
    return { can_reply: true, delivery: pane ? "live" : "resume", busy: pane?.busy ?? false };
  }

  /** External history stays the same ID; never falls back to a fresh conversation. */
  async sendExternalSessionMessage(input: SessionMessageInput) {
    const prompt = cleanString(input.prompt);
    if (!prompt || prompt.startsWith("/") || /[\x00-\x08\x0b-\x1f\x7f]/.test(prompt) || Buffer.byteLength(prompt) > 128 * 1024) throw new Error(bt("b.providers.claude.herdrProvider.3"));
    await this.adopting;
    const owned = this.terminals.get(input.sessionId);
    if (owned?.turn) await owned.turn.done;
    const pane = owned ? undefined : await this.externalPane(input.sessionId);
    if ((pane || owned) && (input.model || input.reasoningEffort)) throw new Error("原会话已经打开，无法更改模型或思考强度");
    if (pane) {
      if (pane.busy) throw new Error(bt("b.providers.claude.herdrProvider.busy"));
      const rpc = this.externalRpc(pane.socket);
      const agent = (await rpc("agent.get", { target: pane.pane })).agent;
      if (agent?.agent_session?.value !== input.sessionId || !["idle", "done"].includes(agent.agent_status)) throw new Error(bt("b.providers.claude.herdrProvider.4"));
      const baseline = await (this.options.external?.stop ?? nativeClaudeStop)(input.sessionId);
      await rpc("agent.prompt", { target: pane.pane, text: input.prompt });
      void this.observeExternal(input, pane, baseline.stop_at ?? "");
      return { provider: this.id, provider_session_id: input.sessionId, turn_id: "" };
    }
    const policy = owned?.policy ?? this.nativePolicy(input.cwd!, input.sessionId);
    // Original native settings/mode remain in force; the temporary gate only adds checks.
    // 你自己在会话里接着说话：保留 Claude 原本的权限模式，要授权时由 App / 桌宠作答（PermissionRequest hook）。
    const { terminal, turn } = owned ? await this.submit({ ...input, policy }, input.onEvent) : await this.launch({ ...input, cwd: input.cwd!, policy }, input.sessionId, input.onEvent, "", true);
    return { provider: this.id, provider_session_id: terminal.id, turn_id: turn.id };
  }

  private externalRpc(socket: string) {
    return this.options.external?.rpc?.(socket) ?? ((method: string, params: Record<string, unknown>) => herdrRequest(socket, method, params));
  }
  private async externalPane(id: string): Promise<ExternalHerdrPane | undefined> {
    const sockets = await (this.options.external?.sockets?.() ?? herdrSessionSockets(this.probe.socket));
    return findExternalHerdrPane(id, sockets, (socket, method, params) => this.externalRpc(socket)(method, params));
  }
  private async observeExternal(input: SessionMessageInput, pane: ExternalHerdrPane, previousStop: string) {
    const deadline = Date.now() + this.config.timeoutMs;
    let blocked = false;
    try {
      while (!this.stopped && Date.now() < deadline) {
        const agent = (await this.externalRpc(pane.socket)("agent.get", { target: pane.pane })).agent;
        if (agent?.agent_session?.value !== input.sessionId) throw new Error(bt("b.providers.claude.herdrProvider.5"));
        if (agent.agent_status === "blocked" && !blocked) {
          blocked = true;
          input.onEvent?.({ provider: this.id, type: "text", session: { provider: this.id, sessionId: input.sessionId }, raw: { method: "herdr/permission_request" }, text: bt("b.providers.claude.herdrProvider.6") });
        } else if (agent.agent_status !== "blocked" && blocked) {
          blocked = false;
          input.onEvent?.({ provider: this.id, type: "status", session: { provider: this.id, sessionId: input.sessionId }, raw: { method: "approval/resolved" } });
        }
        const stop = await (this.options.external?.stop ?? nativeClaudeStop)(input.sessionId);
        if (stop.stop_at && stop.stop_at > previousStop && (!stop.prompt_at || stop.stop_at >= stop.prompt_at) && ["idle", "done"].includes(agent.agent_status)) {
          const detail = await this.readSession(input.sessionId);
          const turns = detail.turns as Array<{ items: Array<Record<string, any>> }>;
          const reply = turns.at(-1)?.items.filter(item => item.type === "agentMessage").map(item => item.text ?? (item.content ?? []).map((block: any) => block.text ?? "").join("\n")).join("\n") ?? "";
          if (reply) input.onEvent?.({ provider: this.id, type: "text", text: reply });
          input.onEvent?.({ provider: this.id, type: "done", session: { provider: this.id, sessionId: input.sessionId } });
          return;
        }
        await Bun.sleep(this.options.pollMs ?? 1000);
      }
      throw new Error(bt("b.providers.claude.herdrProvider.7"));
    } catch {
      input.onEvent?.({ provider: this.id, type: "error", error: bt("b.providers.claude.herdrProvider.8") });
    }
  }

  async listSessions(input: SessionListInput = {}) {
    const offset = Number(input.cursor || 0);
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid Claude history cursor");
    const limit = Math.max(1, Math.min(100, input.limit || 30));
    const sessions = await listSessions({ ...(input.cwd ? { dir: input.cwd } : {}), offset, limit });
    return { data: sessions.map((s) => publicClaudeSessionSummary(s, !!this.terminals.get(s.sessionId)?.turn)), nextCursor: sessions.length === limit ? String(offset + limit) : "" };
  }

  async readSession(id: string, input: SessionReadInput = {}) {
    await this.adopting;
    const info = await getSessionInfo(id);
    if (!info && !this.terminals.has(id)) throw new Error("Claude session not found");
    const messages = input.includeTurns === false ? [] : await readBoundedClaudeSessionHistory(id, info, getSessionMessages);
    const terminal = this.terminals.get(id);
    return { ...publicClaudeSessionDetail(id, info, messages, !!terminal?.turn),
      native_terminal: { mode: "herdr", ...(terminal ? { pane_id: terminal.pane, adopted: !!terminal.adopted, instruction: "在执行节点运行 herdr session attach xuanwu 打开对应 pane 可操作同一个 Claude 终端；不要同时另起 resume 进程。" } : {}) } };
  }

  async interrupt(input: InterruptInput): Promise<void> {
    await this.adopting;
    const terminal = this.terminals.get(input.session.sessionId);
    if (!terminal?.turn) throw new Error("Claude herdr session is not running");
    await this.assertOwner(terminal);
    await this.rpc("agent.send_keys", { target: terminal.pane, keys: ["esc"] });
    this.finish(terminal, new ProviderInterruptedError(input.reason || "Claude terminal interrupted"));
    // Esc 没有结构化取消确认；关闭本任务的 pane，后续 resume，避免把迟到 Stop 归到下一轮。
    if (!await this.close(terminal)) throw new Error("无法确认 Claude 终端已经关闭");
  }

  resolveApproval(id: string, decision: ApprovalDecision) {
    if (this.nativeApprovals.has(id)) { this.nativeApprovals.resolve(id, decision); return Promise.resolve(); }
    return this.broker.resolveApproval(id, decision);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.adopting;
    this.broker.rejectAll("Claude herdr provider stopped");
    this.nativeApprovals.rejectAll("Claude herdr provider stopped");
    await Promise.all([...this.terminals.values()].map(async (terminal) => {
      this.clearIdle(terminal);
      // 已就绪且有台账的终端只断开：Claude 继续运行，停机期间工具调用因 hooks 不可达被拒，重启后接回。
      if (this.store && terminal.ready && !terminal.closing) {
        this.finish(terminal, new ProviderInterruptedError(bt("b.providers.claude.herdrProvider.9")));
        terminal.controller.abort();
        this.terminals.delete(terminal.id);
        terminal.hooks.dispose({ keepFiles: true });
        return;
      }
      this.finish(terminal, new ProviderInterruptedError("Claude herdr provider stopped"));
      await this.close(terminal);
    }));
  }

  private validate(input: SessionCreateInput): void {
    if (this.stopped || !this.probe.ready) throw new Error(this.probe.reason || "Claude herdr provider stopped");
    if (!input.policy) throw new Error("Claude herdr requires a resolved execution policy");
    if (!input.cwd || !statSync(input.cwd).isDirectory()) throw new Error("Claude working directory is unavailable");
    const prompt = cleanString(input.prompt);
    if (!prompt || prompt.startsWith("/") || /[\x00-\x08\x0b-\x1f\x7f]/.test(prompt)) throw new Error("Provide a text prompt without terminal control characters or slash commands; use the native terminal for commands");
    if (Buffer.byteLength(prompt) > 128 * 1024) throw new Error("Claude terminal prompt exceeds 128 KiB");
  }

  private async launch(input: SessionCreateInput, resume = "", onEvent?: (event: ProviderEvent) => void, freshId = "", native = false) {
    this.validate(input);
    const id = resume || freshId || crypto.randomUUID();
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Invalid Claude session ID");
    if (this.reservations.has(id) || this.terminals.has(id)) throw new Error("Claude herdr session is already owned");
    this.reservations.add(id);
    let terminal: Terminal | undefined;
    let hooks: HerdrHooks | undefined;
    try {
      // 已有 herdr 原生会话不得重复 resume，避免同一历史的双写。
      if (resume) {
        const agents = await this.rpc("agent.list", {});
        if (!Array.isArray(agents.agents)) throw new Error("Cannot verify existing herdr sessions");
        if (agents.agents.some((a: any) => a.agent_session?.value === id)) throw new Error("Session is already open in herdr; continue in its terminal");
      }
      hooks = new HerdrHooks(this.probe.curl, id, (body) => terminal ? this.hook(terminal, body) : Promise.resolve({}), this.store?.hooksDir(id), native);
      const created = await this.rpc("workspace.create", { cwd: input.cwd, label: bt("b.providers.claude.herdrProvider.10", { value: id.slice(0, 8) }), focus: false,
        env: { ...this.config.env, HOME: Bun.env.HOME || "", PATH: Bun.env.PATH || "", XUANWU_MANAGED_EXECUTION: "1" } });
      const pane = created.root_pane?.pane_id;
      if (typeof pane !== "string" || !pane) throw new Error("herdr did not return a root pane");
      terminal = { id, pane, cwd: input.cwd, hooks, ready: false, policy: input.policy!, model: cleanString(input.model) || cleanString(this.config.model), controller: new AbortController(),
        terminalId: cleanString(created.root_pane?.terminal_id) || undefined, ...(native ? { native: true } : {}) };
      this.terminals.set(id, terminal);
      this.store?.put({ id, pane, cwd: input.cwd, model: terminal.model, policy: terminal.policy, startedAt: new Date().toISOString(), ...(native ? { native: true } : {}) });
      if (this.stopped) throw new Error("Claude startup cancelled");
      const turn = this.newTurn(terminal, onEvent);
      const args = [this.probe.claude, resume ? "--resume" : "--session-id", id, "--settings", hooks.settings];
      if (terminal.model) args.push("--model", terminal.model);
      if (input.reasoningEffort) args.push("--effort", input.reasoningEffort);
      // 不启用 bypass、不改变用户的 skills/MCP/settings；玄武任务的工具调用经过本次临时 PreToolUse gate，续聊（native）只接原生授权。
      const configDir = Bun.env.CLAUDE_CONFIG_DIR ? `CLAUDE_CONFIG_DIR=${shellQuote(Bun.env.CLAUDE_CONFIG_DIR)} ` : "";
      await this.rpc("pane.send_input", { pane_id: pane, text: "env -u CLAUDECODE -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN -u CLAUDE_CONFIG_DIR " + configDir + args.map(shellQuote).join(" "), keys: ["Enter"] });
      const deadline = Date.now() + Math.min(30_000, this.config.timeoutMs);
      while (!terminal.ready && terminal.turn === turn && !this.stopped && Date.now() < deadline) await Bun.sleep(50);
      if (this.stopped) throw new Error("Claude startup cancelled");
      // claude 在 SessionStart 前退出（如 --resume 找不到会话）只会触发 SessionEnd，结束本轮。
      if (terminal.turn !== turn && !terminal.ready) throw new ClaudeStartupError(bt("b.providers.claude.herdrProvider.11"));
      if (terminal.turn !== turn) throw new Error("Claude startup cancelled");
      if (!terminal.ready) throw new ClaudeStartupError(bt("b.providers.claude.herdrProvider.12"));
      // SessionStart 在后台触发，比输入框就绪早；等待 herdr 明确确认交互可用。
      while (true) {
        if (!terminal.turn || this.stopped) throw new Error("Claude startup cancelled");
        let agent: Record<string, any> | undefined;
        try {
          agent = await this.assertOwner(terminal);
        } catch (error) {
          // herdr 靠扫描进程识别 agent；Claude 启动快时 SessionStart hook 会先于识别到达，
          // 此时 agent.get 报 agent_not_found，属于“尚未就绪”，继续等到截止时间。其他错误照常失败。
          if (!(error instanceof HerdrRequestError && error.code === "agent_not_found")) throw error;
        }
        // herdr 只给经 `agent start` 启动的 agent 报 interactive_ready（且字段为 false 时省略）；
        // 玄武在普通 shell pane 中启动 claude，就绪信号是屏幕检测到输入框后的 idle/done。
        if (agent && !agent.launch_pending && agent.interactive_ready !== false && ["idle", "done"].includes(agent.agent_status)) break;
        if (Date.now() >= deadline) throw new Error(bt("b.providers.claude.herdrProvider.13"));
        await Bun.sleep(100);
      }
      await this.rpc("agent.prompt", { target: pane, text: input.prompt });
      this.monitor(terminal);
      return { terminal, turn };
    } catch (error) {
      if (terminal) { this.finish(terminal, error as Error); await this.close(terminal); }
      else hooks?.dispose();
      throw error;
    } finally { this.reservations.delete(id); }
  }

  private async submit(input: SessionMessageInput, onEvent?: (event: ProviderEvent) => void, freshSessionPrompt?: string, requireExistingSession = false) {
    // 当前只保证原生终端输入，尚未验收运行中输入的消费时机，不把它宣称为 live steer。
    if (input.mode === "steer") throw new Error(bt("b.providers.claude.herdrProvider.14"));
    let terminal = this.terminals.get(input.sessionId);
    if (requireExistingSession && (!terminal?.ready || terminal.turn || terminal.cwd !== input.cwd)) throw new Error("Claude author session is unavailable, busy or has a different cwd");
    // 重启前就在进行的一轮没有调用方；续跑等它按 Stop + idle 收尾（或超时关闭）后再输入，不并发写终端。
    if (terminal?.turn?.adopted) {
      await terminal.turn.done.catch(() => {});
      terminal = this.terminals.get(input.sessionId);
    }
    const info = terminal ? undefined : await (this.options.sessionInfo ?? getSessionInfo)(input.sessionId);
    const cwd = input.cwd || terminal?.cwd || info?.cwd || "";
    this.validate({ ...input, cwd });
    if (!terminal) return this.resumeOrStartFresh({ ...input, cwd }, !!info, onEvent, freshSessionPrompt);
    if (terminal.turn) throw new Error("Claude terminal is busy; wait for the current turn");
    if (cwd !== terminal.cwd || JSON.stringify(input.policy?.requested) !== JSON.stringify(terminal.policy.requested) || (input.model && input.model !== terminal.model)) throw new Error("Close the native session before changing its cwd, model or execution policy");
    // 先占位再 await，防止两个 HTTP 请求同时向同一个终端输入。
    const turn = this.newTurn(terminal, onEvent);
    try {
      await this.assertOwner(terminal);
      await this.rpc("agent.prompt", { target: terminal.pane, text: input.prompt });
      this.monitor(terminal);
      return { terminal, turn };
    } catch (error) { this.finish(terminal, error as Error); await this.close(terminal); throw error; }
  }

  /**
   * 原会话无法续跑时改开新会话，而不是让整轮失败：
   * - 本机没有该会话历史（例如上次启动即失败、会话从未创建）：沿用同一 ID 新建，玄武记录的会话仍然有效；
   * - 有历史但 resume 在 SessionStart 前就退出：换新 ID 新建。
   * 新会话没有原上下文，优先使用携带完整任务的 freshSessionPrompt。
   */
  private async resumeOrStartFresh(input: SessionMessageInput & { cwd: string }, hasHistory: boolean, onEvent?: (event: ProviderEvent) => void, freshSessionPrompt?: string) {
    const fresh = async (id: string, reason: string) => {
      const notice = bt("b.providers.claude.herdrProvider.15", { sessionId: input.sessionId, reason, id });
      const launched = await this.launch({ ...input, prompt: freshSessionPrompt || input.prompt }, "", onEvent, id);
      this.emit(launched.terminal, { provider: this.id, type: "text", session: this.ref(launched.terminal), text: notice });
      return launched;
    };
    if (!hasHistory) return fresh(input.sessionId, bt("b.providers.claude.herdrProvider.16"));
    try {
      return await this.launch(input, input.sessionId, onEvent);
    } catch (error) {
      if (!(error instanceof ClaudeStartupError)) throw error;
      return fresh(crypto.randomUUID(), bt("b.providers.claude.herdrProvider.17"));
    }
  }
}

