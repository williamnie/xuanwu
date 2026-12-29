import type { ProviderRuntimeConfig } from "../../config/env.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";
import { providerSessionStartedEvent } from "../core/sessionLifecycle.ts";
import { normalizedRunEvent } from "../runEvents.ts";
import { ProviderInterruptedError, type ProviderEvent, type SessionCreateInput } from "../types.ts";
import { ClaudePermissionBroker } from "./permissionBroker.ts";
import { HerdrNativeApprovals } from "./herdrNativeApprovals.ts";
import { claudeHookCommandObservation } from "./commandObservation.ts";
import { HerdrHooks, type HookBody } from "./herdrHooks.ts";
import { HerdrTerminalStore } from "./herdrState.ts";
import { transcriptSize, transcriptTurnUsage } from "./herdrTranscriptUsage.ts";
import { inspectHerdr, herdrRequest, type HerdrProbe, type HerdrRpc } from "./herdrTransport.ts";
import type { ExternalHerdrOptions } from "./herdrExternalSessions.ts";
import { bt } from "../../i18n/text.ts";

export type Turn = {
  id: string; started: boolean; blocked?: boolean; stopSeen: boolean; lastMessage: string;
  done: Promise<void>; resolve: () => void; reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>; onEvent?: (event: ProviderEvent) => void;
  /** 服务重启前就在进行的一轮：没有调用方等待，事件只进 eventSink。 */
  adopted?: boolean;
  /** 本轮开始时 transcript 的字节数；轮末从这里起汇总 token 用量。 */
  transcriptOffset?: number;
  /** 终端另起了一个请求就停止预览，不能再把正文发给上一轮。 */
  promptId?: string | null;
  display?: { id: string; next: number; text: string; final: boolean; seen: Set<string> };
};
export type Terminal = {
  id: string; pane: string; cwd: string; hooks: HerdrHooks; ready: boolean;
  policy: NonNullable<SessionCreateInput["policy"]>; model: string;
  turn?: Turn; controller: AbortController; monitor?: ReturnType<typeof setTimeout>;
  closing?: Promise<boolean>; adopted?: boolean;
  /** 续聊进用户自己的会话：保留 Claude 原本的权限模式，不加 PreToolUse 闸门，原生授权交给 App / 桌宠作答。 */
  native?: boolean;
  /** Claude hooks 报告的会话 transcript 路径。 */
  transcript?: string;
  /** herdr 终端实例 ID；pane ID 在 herdr 重启后会复用，关闭裸 shell 前用它确认仍是同一个终端。 */
  terminalId?: string;
  /** 轮次结束后的空闲回收计时器。 */
  idle?: ReturnType<typeof setTimeout>;
  /** Claude 退出后关闭玄武自建 shell 的进行中任务，防止 SessionEnd 与启动失败重复处理。 */
  reaping?: Promise<boolean>;
};
export type HerdrProviderOptions = {
  external?: ExternalHerdrOptions;
  eventSink?: (event: ProviderEvent) => void; probe?: () => HerdrProbe; rpc?: HerdrRpc; pollMs?: number;
  /** 提供时持久化终端台账：服务停止只断开 hooks、保留 pane，重启后核实归属并接回。 */
  stateDir?: string;
  /** 测试注入：查询原生会话历史，默认读取 Claude 本机会话目录。 */
  sessionInfo?: (id: string) => Promise<{ cwd?: string } | undefined>;
  /** 轮次结束后空闲多久关闭 pane（毫秒，0 关闭回收）；默认读 XUANWU_CLAUDE_HERDR_IDLE_CLOSE_MS。 */
  idleCloseMs?: number;
  /** SessionEnd 后等待 pane 回到裸 shell 的时长。 */
  shellReapMs?: number;
};

export const DEFAULT_HERDR_IDLE_CLOSE_MS = 30 * 60_000;

/** 空闲回收时长：未设置或非法时用默认 30 分钟，0 表示不回收。 */
export function herdrIdleCloseMs(value: string | undefined = Bun.env.XUANWU_CLAUDE_HERDR_IDLE_CLOSE_MS): number {
  const text = value?.trim();
  if (!text) return DEFAULT_HERDR_IDLE_CLOSE_MS;
  const ms = Number(text);
  return Number.isFinite(ms) && ms >= 0 ? ms : DEFAULT_HERDR_IDLE_CLOSE_MS;
}

/**
 * herdr 终端生命周期：hooks 事件、轮次收口、归属校验、关闭与重启接回。
 * 对外的 provider 接口在 ClaudeHerdrProvider；这里只处理已存在终端的状态机。
 */
export abstract class HerdrTerminalRuntime {
  readonly id = "claude" as const;
  protected readonly terminals = new Map<string, Terminal>();
  protected readonly broker = new ClaudePermissionBroker();
  protected readonly nativeApprovals = new HerdrNativeApprovals();
  protected probe: HerdrProbe;
  protected readonly rpc: HerdrRpc;
  protected stopped = false;
  protected readonly store?: HerdrTerminalStore;
  protected readonly adopting: Promise<void>;
  protected readonly idleCloseMs: number;

  constructor(protected readonly config: ProviderRuntimeConfig, protected readonly options: HerdrProviderOptions = {}) {
    this.probe = (options.probe ?? (() => inspectHerdr(config)))();
    this.rpc = options.rpc ?? ((method, params) => herdrRequest(this.probe.socket, method, params));
    if (options.stateDir) this.store = new HerdrTerminalStore(options.stateDir);
    this.idleCloseMs = options.idleCloseMs ?? herdrIdleCloseMs();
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
        const hooks = new HerdrHooks(this.probe.curl, record.id, (body) => terminal ? this.hook(terminal, body) : Promise.resolve({}), store.hooksDir(record.id), record.native);
        const terminalId = await this.paneTerminalId(record.pane);
        terminal = { id: record.id, pane: record.pane, cwd: record.cwd, hooks, ready: true, policy: record.policy, model: record.model, controller: new AbortController(), adopted: true, terminalId, ...(record.native ? { native: true } : {}) };
        this.terminals.set(record.id, terminal);
        if (!["idle", "done"].includes(agent.agent_status)) {
          const turn = this.newTurn(terminal);
          turn.started = true;
          turn.adopted = true;
          this.monitor(terminal);
        } else this.armIdle(terminal); // 重启前已空闲的终端同样按空闲时长回收。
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
    this.clearIdle(terminal);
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

  /** 预览只活在当前轮次里。Stop 的最终正文仍单独交付一次。 */
  nativePreview(sessionId: string, turnId: string): string | undefined {
    const turn = this.terminals.get(sessionId)?.turn;
    return turn?.id === turnId ? turn.display?.text : undefined;
  }

  protected async hook(terminal: Terminal, body: HookBody): Promise<Record<string, unknown>> {
    const event = body.hook_event_name;
    if (event === "MessageDisplay") {
      const turn = terminal.turn;
      const { message_id: id, index, delta, final } = body;
      if (!terminal.native || !turn?.started || !turn.onEvent || turn.promptId === null || turn.promptId && body.prompt_id !== turn.promptId ||
          typeof id !== "string" || !id || id.length > 128 || !Number.isSafeInteger(index) ||
          typeof delta !== "string" || typeof final !== "boolean") return {};
      // 工具调用前后会换消息编号。只接连续的整行，漏片或超长时等最终原文。
      if (index === 0 && !turn.display?.seen.has(id)) {
        const seen = turn.display?.seen ?? new Set<string>();
        seen.add(id);
        turn.display = { id, next: 0, text: "", final: false, seen };
      }
      const part = turn.display;
      if (part && part.id === id && !part.final && part.next === index && part.text.length + delta.length <= 64_000) {
        part.text += delta;
        part.next++;
        part.final = final;
      }
      return {};
    }
    if (typeof body.transcript_path === "string" && body.transcript_path) terminal.transcript = body.transcript_path;
    if (event === "SessionStart") {
      await this.rpc("pane.report_agent_session", { pane_id: terminal.pane, source: "herdr:claude", agent: "claude", agent_session_id: terminal.id });
      terminal.ready = true;
    } else if (event === "UserPromptSubmit") {
      if (!terminal.turn) this.newTurn(terminal); // 人在同一个 pane 输入也进入统一生命周期。
      const turn = terminal.turn!;
      if (!turn.started) {
        turn.transcriptOffset = transcriptSize(terminal.transcript);
        turn.promptId = body.prompt_id;
      } else if (turn.promptId !== body.prompt_id) {
        turn.promptId = null;
        turn.display = undefined;
      }
      turn.started = true;
      turn.stopSeen = false;
      this.emit(terminal, providerSessionStartedEvent("claude", terminal.id, { method: "herdr/UserPromptSubmit", turnId: turn.id }));
      this.monitor(terminal);
    } else if (event === "PreToolUse") {
      if (terminal.turn) terminal.turn.stopSeen = false;
      // 提问本身没有文件/命令副作用，交给真实 TUI 展示选项并接受用户回答。
      if (body.tool_name === "AskUserQuestion") return {};
      if (terminal.native) {
        // 原生权限模式：放行与否由 Claude 自己的设置决定，要问时走下面的 PermissionRequest。
        this.emit(terminal, { provider: this.id, type: "tool", session: this.ref(terminal), text: cleanString(body.tool_name) });
        return {};
      }
      const result = await this.broker.callback({ cwd: terminal.cwd, invocationRef: terminal.id, policy: terminal.policy, session: () => this.ref(terminal), onEvent: (e) => this.emit(terminal, e) })(
        cleanString(body.tool_name), body.tool_input || {}, { signal: terminal.controller.signal, toolUseID: cleanString(body.tool_use_id), requestId: crypto.randomUUID() }
      );
      this.emit(terminal, { provider: this.id, type: "tool", session: this.ref(terminal), text: cleanString(body.tool_name) });
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: result?.behavior === "allow" ? "allow" : "deny", permissionDecisionReason: result?.behavior === "deny" ? result.message : result?.behavior === "allow" ? bt("b.providers.claude.herdrTerminals.1") : bt("b.providers.claude.herdrTerminals.2") } };
    } else if (event === "PostToolUse" || event === "PostToolUseFailure") {
      // Bash 结果按 SDK 流同样的 item/completed 命令项上报，完成卡才能拿到命令、输出和退出码。
      const item = claudeHookCommandObservation(body);
      if (item) {
        this.emit(terminal, { provider: this.id, type: "tool_result", session: this.ref(terminal), command: cleanString(item.command), status: cleanString(item.status),
          text: cleanString(item.aggregatedOutput), raw: { method: "item/completed", payload: JSON.stringify({ item }) } });
      } else {
        this.emit(terminal, { provider: this.id, type: "tool_result", session: this.ref(terminal), text: redactSensitiveText(JSON.stringify(body.tool_response ?? body.error ?? "")).slice(0, 64 * 1024) });
      }
    } else if (event === "PermissionRequest" && terminal.native) {
      return await this.nativeApprovals.request(terminal.id, body, (e) => this.emit(terminal, e), () => this.ref(terminal));
    } else if (event === "PermissionRequest") {
      this.emit(terminal, { provider: this.id, type: "text", session: this.ref(terminal), raw: { method: "herdr/permission_request" }, text: bt("b.providers.claude.herdrTerminals.3") });
    } else if (event === "Stop" && terminal.turn?.started) {
      terminal.turn.stopSeen = true;
      terminal.turn.lastMessage = cleanString(body.last_assistant_message);
    } else if (event === "SessionEnd") {
      this.finish(terminal, new Error("Claude terminal exited"));
      terminal.ready = false;
      this.clearIdle(terminal);
      this.terminals.delete(terminal.id);
      this.store?.remove(terminal.id);
      setTimeout(() => terminal.hooks.dispose(), 0);
      // 只在 pane 回到玄武启动 Claude 的那个空 shell 时关闭；用户在里面另起了命令则保留。
      void this.closeBareShell(terminal, this.options.shellReapMs ?? 5000);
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
        // 终端的原生提问不一定有 PermissionRequest。只在进入和离开等待时通知，不把轮询当成进展。
        const blocked = agent.agent_status === "blocked";
        if (terminal.turn && blocked !== !!terminal.turn.blocked) {
          terminal.turn.blocked = blocked;
          this.emit(terminal, { provider: this.id, type: "raw", status: agent.agent_status, session: this.ref(terminal), raw: { method: "herdr/status" } });
        }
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
    this.nativeApprovals.rejectInvocation(terminal.id, "Claude turn ended");
    if (turn.lastMessage) this.emit(terminal, { provider: this.id, type: "text", session: this.ref(terminal), text: redactSensitiveText(turn.lastMessage) });
    const outcome = error ? error instanceof ProviderInterruptedError ? "interrupted" : "failed" : "succeeded";
    const usage = turn.transcriptOffset === undefined ? undefined : transcriptTurnUsage(terminal.transcript, turn.transcriptOffset, this.ref(terminal));
    this.emit(terminal, { provider: this.id, type: error ? "error" : "done", session: this.ref(terminal), error: error ? redactSensitiveText(error.message) : undefined,
      runEvent: normalizedRunEvent({ provider: this.id, method: "herdr/turn_end", kind: error ? "error" : "completed", outcome, session: this.ref(terminal), terminal: true,
        ...usage }) });
    terminal.turn = undefined;
    if (error) turn.reject(error); else turn.resolve();
    if (this.terminals.get(terminal.id) === terminal && !terminal.closing) this.armIdle(terminal);
  }

  /**
   * Issue 跑完、会话不再续聊时 Claude 进程会一直空闲占内存；空闲超过 idleCloseMs 后关闭 pane。
   * 关闭前同样核实归属；之后的续跑走 --resume，原生历史不受影响。
   */
  protected armIdle(terminal: Terminal): void {
    this.clearIdle(terminal);
    if (!this.idleCloseMs || this.stopped) return;
    terminal.idle = setTimeout(async () => {
      terminal.idle = undefined;
      const current = () => !terminal.turn && !terminal.closing && !this.stopped && this.terminals.get(terminal.id) === terminal;
      if (!current()) return;
      try {
        const agent = await this.assertOwner(terminal);
        if (!["idle", "done"].includes(agent.agent_status)) { this.armIdle(terminal); return; }
      } catch { /* 归属已变或 Claude 已退出：交给 close 判断能否安全关闭。 */ }
      if (current()) await this.close(terminal).catch(() => {});
    }, this.idleCloseMs);
  }

  protected clearIdle(terminal: Terminal): void {
    if (terminal.idle) clearTimeout(terminal.idle);
    terminal.idle = undefined;
  }

  protected async paneTerminalId(pane: string): Promise<string | undefined> {
    try { return cleanString((await this.rpc("pane.get", { pane_id: pane })).pane?.terminal_id) || undefined; } catch { return undefined; }
  }

  /**
   * Claude 已退出、pane 里只剩玄武启动它的 shell（前台进程组就是 shell 本身）时关闭 pane，
   * 并把最后几行终端输出写进事件，退出原因不随 pane 丢失。终端实例对不上或另有前台进程时一律保留。
   */
  protected closeBareShell(terminal: Terminal, waitMs: number): Promise<boolean> {
    if (terminal.reaping) return terminal.reaping;
    terminal.reaping = (async () => {
      if (!terminal.terminalId) return false;
      const deadline = Date.now() + waitMs;
      try {
        while (true) {
          if (await this.paneTerminalId(terminal.pane) !== terminal.terminalId) return false;
          const info = (await this.rpc("pane.process_info", { pane_id: terminal.pane })).process_info;
          if (info?.shell_pid && info.foreground_process_group_id === info.shell_pid) break;
          if (Date.now() >= deadline) return false;
          await Bun.sleep(Math.min(200, this.options.pollMs ?? 200));
        }
        const tail = await this.rpc("pane.read", { pane_id: terminal.pane, source: "recent", lines: 20 }).then((r) => cleanString(r.read?.text)).catch(() => "");
        await this.rpc("pane.close", { pane_id: terminal.pane });
        this.emit(terminal, { provider: this.id, type: "text", session: this.ref(terminal), text: bt("b.providers.claude.herdrTerminals.5", { pane: terminal.pane, value: tail ? bt("b.providers.claude.herdrTerminals.4", { value: redactSensitiveText(tail).slice(-4000) }) : "" }) });
        return true;
      } catch { return false; }
    })();
    return terminal.reaping;
  }

  protected async close(terminal: Terminal): Promise<boolean> {
    if (terminal.closing) return terminal.closing;
    terminal.closing = (async () => {
      terminal.controller.abort();
      this.clearIdle(terminal);
      try {
        await this.assertOwner(terminal);
        await this.rpc("pane.close", { pane_id: terminal.pane });
      } catch {
        // Claude 已退出且只剩空 shell 时可安全关闭；其他情况（owner 已换、另有进程）留下 pane 给用户检查，不猜测归属。
        if (!await this.closeBareShell(terminal, 0)) {
          this.emit(terminal, { provider: this.id, type: "text", session: this.ref(terminal), text: bt("b.providers.claude.herdrTerminals.6", { pane: terminal.pane }) });
          return false;
        }
      } finally {
        this.terminals.delete(terminal.id);
        this.store?.remove(terminal.id);
        terminal.hooks.dispose();
      }
      return true;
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
