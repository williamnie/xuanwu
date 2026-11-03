import type { ProviderRuntimeConfig } from "../../config/env.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";
import { providerSessionStartedEvent } from "../core/sessionLifecycle.ts";
import { normalizedRunEvent } from "../runEvents.ts";
import { ProviderInterruptedError, type ProviderEvent, type SessionCreateInput } from "../types.ts";
import { ClaudePermissionBroker } from "./permissionBroker.ts";
import { claudeHookCommandObservation } from "./commandObservation.ts";
import { HerdrHooks, type HookBody } from "./herdrHooks.ts";
import { HerdrTerminalStore } from "./herdrState.ts";
import { transcriptSize, transcriptTurnCost } from "./herdrTranscriptUsage.ts";
import { inspectHerdr, herdrRequest, type HerdrProbe, type HerdrRpc } from "./herdrTransport.ts";

export type Turn = {
  id: string; started: boolean; stopSeen: boolean; lastMessage: string;
  done: Promise<void>; resolve: () => void; reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>; onEvent?: (event: ProviderEvent) => void;
  /** 服务重启前就在进行的一轮：没有调用方等待，事件只进 eventSink。 */
  adopted?: boolean;
  /** 本轮开始时 transcript 的字节数；轮末从这里起汇总 token 用量。 */
  transcriptOffset?: number;
};
export type Terminal = {
  id: string; pane: string; cwd: string; hooks: HerdrHooks; ready: boolean;
  policy: NonNullable<SessionCreateInput["policy"]>; model: string;
  turn?: Turn; controller: AbortController; monitor?: ReturnType<typeof setTimeout>;
  closing?: Promise<void>; adopted?: boolean;
  /** Claude hooks 报告的会话 transcript 路径。 */
  transcript?: string;
};
export type HerdrProviderOptions = {
  eventSink?: (event: ProviderEvent) => void; probe?: () => HerdrProbe; rpc?: HerdrRpc; pollMs?: number;
  /** 提供时持久化终端台账：服务停止只断开 hooks、保留 pane，重启后核实归属并接回。 */
  stateDir?: string;
  /** 测试注入：查询原生会话历史，默认读取 Claude 本机会话目录。 */
  sessionInfo?: (id: string) => Promise<{ cwd?: string } | undefined>;
};

/**
 * herdr 终端生命周期：hooks 事件、轮次收口、归属校验、关闭与重启接回。
 * 对外的 provider 接口在 ClaudeHerdrProvider；这里只处理已存在终端的状态机。
 */
export abstract class HerdrTerminalRuntime {
  readonly id = "claude" as const;
  protected readonly terminals = new Map<string, Terminal>();
  protected readonly broker = new ClaudePermissionBroker();
  protected probe: HerdrProbe;
  protected readonly rpc: HerdrRpc;
  protected stopped = false;
  protected readonly store?: HerdrTerminalStore;
  protected readonly adopting: Promise<void>;

  constructor(protected readonly config: ProviderRuntimeConfig, protected readonly options: HerdrProviderOptions = {}) {
    this.probe = (options.probe ?? (() => inspectHerdr(config)))();
    this.rpc = options.rpc ?? ((method, params) => herdrRequest(this.probe.socket, method, params));
    if (options.stateDir) this.store = new HerdrTerminalStore(options.stateDir);
    this.adopting = this.adopt().catch(() => {});
  }

  /**
   * 重启接回：逐条核实台账中的 pane 仍由同一 Claude 会话占用，再在原目录重新监听 hooks。
   * herdr 不可达时保留台账待下次重启；归属不符或 pane 已不在则丢弃，删掉其 hooks 使残留终端的工具调用被拒。
   */
  protected async adopt(): Promise<void> {
    const store = this.store;
    if (!store) return;
    const records = store.list();
    if (!this.probe.ready) { store.pruneHooks(new Set(records.map((r) => r.id))); return; }
    try {
      const agents = await this.rpc("agent.list", {});
      if (!Array.isArray(agents.agents)) throw new Error("invalid agent list");
    } catch { store.pruneHooks(new Set(records.map((r) => r.id))); return; }
    for (const record of records) {
      let terminal: Terminal | undefined;
      try {
        const agent = (await this.rpc("agent.get", { target: record.pane })).agent;
        if (!agent || agent.agent_session?.value !== record.id) throw new Error("owner changed");
        const hooks = new HerdrHooks(this.probe.curl, record.id, (body) => terminal ? this.hook(terminal, body) : Promise.resolve({}), store.hooksDir(record.id));
        terminal = { id: record.id, pane: record.pane, cwd: record.cwd, hooks, ready: true, policy: record.policy, model: record.model, controller: new AbortController(), adopted: true };
        this.terminals.set(record.id, terminal);
        if (!["idle", "done"].includes(agent.agent_status)) {
          const turn = this.newTurn(terminal);
          turn.started = true;
          turn.adopted = true;
          this.monitor(terminal);
        }
      } catch {
        if (terminal) { this.terminals.delete(terminal.id); terminal.hooks.dispose(); }
        store.remove(record.id);
      }
    }
    const adopted = new Set(this.terminals.keys());
    store.pruneHooks(adopted, adopted);
  }

  protected newTurn(terminal: Terminal, onEvent?: (event: ProviderEvent) => void): Turn {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const done = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    // 会话 API 入队即返回，后台失败通过事件交付，避免未订阅 Promise 拒绝。
    void done.catch(() => {});
    const timer = setTimeout(() => {
      this.finish(terminal, new Error("Claude herdr turn timed out; inspect terminal/history"));
      void this.close(terminal).catch(() => {});
    }, this.config.timeoutMs);
    const turn = { id: crypto.randomUUID(), started: false, stopSeen: false, lastMessage: "", done, resolve, reject, timer, onEvent };
    terminal.turn = turn;
    return turn;
  }

  protected async hook(terminal: Terminal, body: HookBody): Promise<Record<string, unknown>> {
    const event = body.hook_event_name;
    if (typeof body.transcript_path === "string" && body.transcript_path) terminal.transcript = body.transcript_path;
    if (event === "SessionStart") {
      await this.rpc("pane.report_agent_session", { pane_id: terminal.pane, source: "herdr:claude", agent: "claude", agent_session_id: terminal.id });
      terminal.ready = true;
    } else if (event === "UserPromptSubmit") {
      if (!terminal.turn) this.newTurn(terminal); // 人在同一个 pane 输入也进入统一生命周期。
      if (!terminal.turn!.started) terminal.turn!.transcriptOffset = transcriptSize(terminal.transcript);
      terminal.turn!.started = true;
      terminal.turn!.stopSeen = false;
      this.emit(terminal, providerSessionStartedEvent("claude", terminal.id, { method: "herdr/UserPromptSubmit", turnId: terminal.turn!.id }));
      this.monitor(terminal);
    } else if (event === "PreToolUse") {
      if (terminal.turn) terminal.turn.stopSeen = false;
      // 提问本身没有文件/命令副作用，交给真实 TUI 展示选项并接受用户回答。
      if (body.tool_name === "AskUserQuestion") return {};
      const result = await this.broker.callback({ cwd: terminal.cwd, invocationRef: terminal.id, policy: terminal.policy, session: () => this.ref(terminal), onEvent: (e) => this.emit(terminal, e) })(
        cleanString(body.tool_name), body.tool_input || {}, { signal: terminal.controller.signal, toolUseID: cleanString(body.tool_use_id), requestId: crypto.randomUUID() }
      );
      this.emit(terminal, { provider: this.id, type: "tool", session: this.ref(terminal), text: cleanString(body.tool_name) });
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: result?.behavior === "allow" ? "allow" : "deny", permissionDecisionReason: result?.behavior === "deny" ? result.message : result?.behavior === "allow" ? "玄武执行策略已批准" : "无法确认执行策略" } };
    } else if (event === "PostToolUse" || event === "PostToolUseFailure") {
      // Bash 结果按 SDK 流同样的 item/completed 命令项上报，完成卡才能拿到命令、输出和退出码。
      const item = claudeHookCommandObservation(body);
      if (item) {
        this.emit(terminal, { provider: this.id, type: "tool_result", session: this.ref(terminal), command: cleanString(item.command), status: cleanString(item.status),
          text: cleanString(item.aggregatedOutput), raw: { method: "item/completed", payload: JSON.stringify({ item }) } });
      } else {
        this.emit(terminal, { provider: this.id, type: "tool_result", session: this.ref(terminal), text: redactSensitiveText(JSON.stringify(body.tool_response ?? body.error ?? "")).slice(0, 64 * 1024) });
      }
    } else if (event === "PermissionRequest") {
      this.emit(terminal, { provider: this.id, type: "text", session: this.ref(terminal), text: "Claude 原生终端正在等待确认，请在执行节点运行 herdr session attach xuanwu 打开对应 pane 处理。" });
    } else if (event === "Stop" && terminal.turn?.started) {
      terminal.turn.stopSeen = true;
      terminal.turn.lastMessage = cleanString(body.last_assistant_message);
    } else if (event === "SessionEnd") {
      this.finish(terminal, new Error("Claude terminal exited"));
      terminal.ready = false;
      // 已退出的终端保留给人查看，不能关闭可能已启动其他命令的 shell。
      this.terminals.delete(terminal.id);
      this.store?.remove(terminal.id);
      setTimeout(() => terminal.hooks.dispose(), 0);
    }
    return {};
  }

  protected monitor(terminal: Terminal): void {
    if (terminal.monitor || !terminal.turn) return;
    terminal.monitor = setTimeout(async () => {
      terminal.monitor = undefined;
      if (!terminal.turn || !this.terminals.has(terminal.id)) return;
      try {
        const agent = await this.assertOwner(terminal);
        // Stop 可能被用户的其他 hooks 阻止；同时确认终端已回到 idle/done。
        // 仅屏幕空闲、RPC 入队成功或进程退出都不能作为成功证据。
        if (terminal.turn?.stopSeen && ["idle", "done"].includes(agent.agent_status)) this.finish(terminal);
        else this.monitor(terminal);
      } catch (error) { this.finish(terminal, error as Error); await this.close(terminal); }
    }, this.options.pollMs ?? 1000);
  }

  protected async assertOwner(terminal: Terminal) {
    const result = await this.rpc("agent.get", { target: terminal.pane });
    const agent = result.agent;
    if (!agent || agent.agent_session?.value !== terminal.id) throw new Error("herdr pane owner changed or Claude exited; no input sent");
    return agent;
  }

  protected finish(terminal: Terminal, error?: Error): void {
    const turn = terminal.turn;
    if (!turn) return;
    clearTimeout(turn.timer);
    if (terminal.monitor) clearTimeout(terminal.monitor);
    terminal.monitor = undefined;
    this.broker.rejectInvocation(terminal.id, "Claude turn ended");
    if (turn.lastMessage) this.emit(terminal, { provider: this.id, type: "text", session: this.ref(terminal), text: redactSensitiveText(turn.lastMessage) });
    const outcome = error ? error instanceof ProviderInterruptedError ? "interrupted" : "failed" : "succeeded";
    const cost = turn.transcriptOffset === undefined ? undefined : transcriptTurnCost(terminal.transcript, turn.transcriptOffset, this.ref(terminal));
    this.emit(terminal, { provider: this.id, type: error ? "error" : "done", session: this.ref(terminal), error: error ? redactSensitiveText(error.message) : undefined,
      runEvent: normalizedRunEvent({ provider: this.id, method: "herdr/turn_end", kind: error ? "error" : "completed", outcome, session: this.ref(terminal), terminal: true,
        ...(cost ? { cost, metadata: { usage_scope: "attempt" } } : {}) }) });
    terminal.turn = undefined;
    if (error) turn.reject(error); else turn.resolve();
  }

  protected async close(terminal: Terminal): Promise<void> {
    if (terminal.closing) return terminal.closing;
    terminal.closing = (async () => {
      terminal.controller.abort();
      try {
        // 启动尚未确认或 owner 已换时留下 pane 给用户检查，不能猜测进程归属。
        await this.assertOwner(terminal);
        await this.rpc("pane.close", { pane_id: terminal.pane });
      } catch {
        this.emit(terminal, { provider: this.id, type: "text", session: this.ref(terminal), text: `未能确认关闭 herdr pane ${terminal.pane}，请在原生终端检查；玄武 hooks 已停用并拒绝后续工具执行。` });
      } finally {
        this.terminals.delete(terminal.id);
        this.store?.remove(terminal.id);
        terminal.hooks.dispose();
      }
    })();
    return terminal.closing;
  }

  protected ref(terminal: Terminal) { return { provider: this.id, sessionId: terminal.id, turnId: terminal.turn?.id }; }
  protected emit(terminal: Terminal, event: ProviderEvent) {
    const method = event.raw?.method || `herdr/${event.type}`;
    (terminal.turn?.onEvent ?? this.options.eventSink)?.({
      ...event,
      raw: event.raw ?? { method },
      runEvent: event.runEvent ?? normalizedRunEvent({ provider: this.id, method, kind: "progress", outcome: "running", session: event.session })
    });
  }
}
