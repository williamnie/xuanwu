import { statSync } from "node:fs";
import { getSessionInfo, getSessionMessages, listSessions } from "@anthropic-ai/claude-agent-sdk";
import type { ProviderRuntimeConfig } from "../../config/env.ts";
import { cleanString } from "../../util/values.ts";
import { ProviderInterruptedError, type ExecutorProvider, type ProviderEvent, type ProviderRunInput, type ProviderRecoveryInput, type SessionCreateInput, type SessionMessageInput, type SessionListInput, type SessionReadInput, type InterruptInput, type ApprovalDecision, type ProviderRuntimeStatus } from "../types.ts";
import { publicClaudeSessionDetail, publicClaudeSessionSummary, readBoundedClaudeSessionHistory } from "./sessionHistory.ts";
import { HerdrHooks } from "./herdrHooks.ts";
import { HerdrTerminalRuntime, type HerdrProviderOptions, type Terminal } from "./herdrTerminals.ts";
import { HerdrRequestError, inspectHerdr, shellQuote } from "./herdrTransport.ts";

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
    if (input.images?.length) throw new Error("herdr 模式请在原生终端添加附件，当前 API 不支持图片输入");
    const { terminal, turn } = await this.launch(input, "", input.onEvent);
    await turn.done;
    return { runId: `herdr:${terminal.id}:${turn.id}`, session: { provider: this.id, sessionId: terminal.id, turnId: turn.id } };
  }

  async recover(input: ProviderRecoveryInput) {
    await this.adopting;
    if (input.images?.length) throw new Error("herdr 模式请在原生终端添加附件，当前 API 不支持图片输入");
    const { terminal, turn } = await this.submit({ ...input, sessionId: input.session.sessionId }, input.onEvent, input.freshSessionPrompt);
    await turn.done;
    return { runId: `herdr:${terminal.id}:${turn.id}`, session: { provider: this.id, sessionId: terminal.id, turnId: turn.id } };
  }

  async createSession(input: SessionCreateInput) {
    await this.adopting;
    const { terminal, turn } = await this.launch(input);
    return { id: `claude:${terminal.id}`, provider: this.id, provider_session_id: terminal.id, thread_id: terminal.id, provider_turn_id: turn.id, turn_id: turn.id };
  }

  async sendSessionMessage(input: SessionMessageInput) {
    await this.adopting;
    const { terminal, turn } = await this.submit(input, input.onEvent);
    return { provider: this.id, provider_session_id: terminal.id, sessionId: terminal.id, turn_id: turn.id };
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
    await this.close(terminal);
  }

  resolveApproval(id: string, decision: ApprovalDecision) { return this.broker.resolveApproval(id, decision); }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.adopting;
    this.broker.rejectAll("Claude herdr provider stopped");
    await Promise.all([...this.terminals.values()].map(async (terminal) => {
      this.clearIdle(terminal);
      // 已就绪且有台账的终端只断开：Claude 继续运行，停机期间工具调用因 hooks 不可达被拒，重启后接回。
      if (this.store && terminal.ready && !terminal.closing) {
        this.finish(terminal, new ProviderInterruptedError("玄武服务停止；herdr 终端保留，重启后自动接回"));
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

  private async launch(input: SessionCreateInput, resume = "", onEvent?: (event: ProviderEvent) => void, freshId = "") {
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
      hooks = new HerdrHooks(this.probe.curl, id, (body) => terminal ? this.hook(terminal, body) : Promise.resolve({}), this.store?.hooksDir(id));
      const created = await this.rpc("workspace.create", { cwd: input.cwd, label: `玄武 Claude ${id.slice(0, 8)}`, focus: false,
        env: { ...this.config.env, HOME: Bun.env.HOME || "", PATH: Bun.env.PATH || "", XUANWU_MANAGED_EXECUTION: "1" } });
      const pane = created.root_pane?.pane_id;
      if (typeof pane !== "string" || !pane) throw new Error("herdr did not return a root pane");
      terminal = { id, pane, cwd: input.cwd, hooks, ready: false, policy: input.policy!, model: cleanString(input.model) || cleanString(this.config.model), controller: new AbortController(),
        terminalId: cleanString(created.root_pane?.terminal_id) || undefined };
      this.terminals.set(id, terminal);
      this.store?.put({ id, pane, cwd: input.cwd, model: terminal.model, policy: terminal.policy, startedAt: new Date().toISOString() });
      if (this.stopped) throw new Error("Claude startup cancelled");
      const turn = this.newTurn(terminal, onEvent);
      const args = [this.probe.claude, resume ? "--resume" : "--session-id", id, "--settings", hooks.settings];
      if (terminal.model) args.push("--model", terminal.model);
      if (input.reasoningEffort) args.push("--effort", input.reasoningEffort);
      // 不启用 bypass、不改变用户的 skills/MCP/settings；工具调用仍经过本次临时 PreToolUse gate。
      const configDir = Bun.env.CLAUDE_CONFIG_DIR ? `CLAUDE_CONFIG_DIR=${shellQuote(Bun.env.CLAUDE_CONFIG_DIR)} ` : "";
      await this.rpc("pane.send_input", { pane_id: pane, text: "env -u CLAUDECODE -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN -u CLAUDE_CONFIG_DIR " + configDir + args.map(shellQuote).join(" "), keys: ["Enter"] });
      const deadline = Date.now() + Math.min(30_000, this.config.timeoutMs);
      while (!terminal.ready && terminal.turn === turn && !this.stopped && Date.now() < deadline) await Bun.sleep(50);
      if (this.stopped) throw new Error("Claude startup cancelled");
      // claude 在 SessionStart 前退出（如 --resume 找不到会话）只会触发 SessionEnd，结束本轮。
      if (terminal.turn !== turn && !terminal.ready) throw new ClaudeStartupError("Claude 在启动阶段退出（SessionStart 之前），未发送任务；退出前的终端输出见会话日志");
      if (terminal.turn !== turn) throw new Error("Claude startup cancelled");
      if (!terminal.ready) throw new ClaudeStartupError("Claude 启动 hook 未就绪，请在 herdr 终端检查登录、目录信任和 hooks 设置；未发送任务");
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
        if (Date.now() >= deadline) throw new Error("Claude 终端未就绪，请在 herdr 检查登录、目录信任或确认框；未发送任务");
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

  private async submit(input: SessionMessageInput, onEvent?: (event: ProviderEvent) => void, freshSessionPrompt?: string) {
    // 当前只保证原生终端输入，尚未验收运行中输入的消费时机，不把它宣称为 live steer。
    if (input.mode === "steer") throw new Error("herdr live steer 尚未验证；请在原生终端操作或等待当前轮结束");
    let terminal = this.terminals.get(input.sessionId);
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
      const notice = `原 Claude 会话 ${input.sessionId} ${reason}，已改为开启新会话 ${id}。`;
      const launched = await this.launch({ ...input, prompt: freshSessionPrompt || input.prompt }, "", onEvent, id);
      this.emit(launched.terminal, { provider: this.id, type: "text", session: this.ref(launched.terminal), text: notice });
      return launched;
    };
    if (!hasHistory) return fresh(input.sessionId, "没有可续跑的历史");
    try {
      return await this.launch(input, input.sessionId, onEvent);
    } catch (error) {
      if (!(error instanceof ClaudeStartupError)) throw error;
      return fresh(crypto.randomUUID(), "续跑启动失败");
    }
  }
}

