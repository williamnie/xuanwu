/**
 * TD-2 7.1 / 7.3 PluginSupervisor：每个已启用插件实例一个，负责起进程、读输出、重启、健康。
 *
 * poll：按间隔跑一次；上一次没结束时跳过本次；只有进程成功退出才保存本次最后一个游标。
 * stream：常驻；游标行在它之前的事件落库后立即保存；退出后按 5s → 15s → 1min → 5min 退避重启，
 *   连续稳定运行 10 分钟后退避清零；1 小时内重启 ≥ 10 次熔断为 failed；auth_required 停止重启。
 * history / send（TD-2 第 6 节）：一次性进程，与常驻进程互不影响；失败记 degraded。
 * 断档与补拉（TD-2 7.4）见 pluginGapTracker.ts。
 */
import { runMedia, type MediaResult } from "./pluginMedia.ts";
import { runDirectory, type DirectoryResult } from "./pluginDirectory.ts";
import { resolveSourceRuntime, type SourceRuntimeSettings } from "../../pi/intake/connectorManifestV1Source.ts";
import type { PluginDefaultTiers } from "../../pi/inbox/inboxTier.ts";
import { hostBaseEnv, missingRequirements, runPluginCommand } from "./pluginEnv.ts";
import { PluginHealthTracker, type PluginFailReason, type PluginHealthSnapshot } from "./pluginHealth.ts";
import { LineRateLimiter } from "./pluginLines.ts";
import { PluginRun, type PluginRunResult } from "./pluginRun.ts";
import type { PluginSupervisorOptions } from "./pluginSupervisorOptions.ts";
import { SourceEventSink, type SinkIngestMode } from "./sourceEventSink.ts";
import {
  SendNotStarted, runHistory, runSend,
  type ActionCommand, type HistoryCounts, type HistoryRequest, type HistoryResult, type SendOutcome, type SendRequest
} from "./pluginActions.ts";
import type { CatchUpReport, PluginGap } from "./pluginGaps.ts";
import { PluginGapTracker } from "./pluginGapTracker.ts";
import { pluginActionCommand, pluginEnv, type ActionKind } from "./pluginActionCommand.ts";

export const STREAM_BACKOFF_MS = [5_000, 15_000, 60_000, 300_000];
export const STREAM_STABLE_MS = 10 * 60_000;
export const RESTART_CIRCUIT = { maxRestarts: 10, windowMs: 60 * 60_000 };
export const POLL_TIMEOUT_DEFAULT_MS = 10 * 60_000;
export const POLL_STOP_GRACE_MS = 5_000;
export const AUTH_CHECK_TIMEOUT_MS = 30_000;
/** 重新起进程后等多久再补拉（给插件连上渠道的时间，连接期间的消息也落在补拉窗口内） */
export { CATCH_UP_DELAY_MS } from "./pluginGapTracker.ts";

export type { PluginSupervisorOptions } from "./pluginSupervisorOptions.ts";

const EMPTY_COUNTS: HistoryCounts = { stored: 0, pending: 0, duplicates: 0, excluded: 0, invalid: 0, errors: 0 };

export class PluginSupervisor {
  readonly runtime: SourceRuntimeSettings;
  private readonly health: PluginHealthTracker;
  private readonly sink: SourceEventSink;
  private readonly limiter: LineRateLimiter;
  private readonly clock: () => number;
  private current: PluginRun | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private attempt = 0;
  private restartTimes: number[] = [];
  private readonly gapTracker: PluginGapTracker;

  constructor(private readonly options: PluginSupervisorOptions) {
    this.clock = options.clock ?? Date.now;
    this.runtime = resolveSourceRuntime(options.plugin.manifest.source);
    this.health = new PluginHealthTracker(this.runtime.mode, this.clock);
    this.limiter = new LineRateLimiter(options.linesPerSecond, this.clock);
    this.sink = new SourceEventSink({
      db: options.db,
      source: options.instanceId,
      selfIds: () => options.registry.selfIds(options.instanceId),
      defaultTiers: options.plugin.manifest.source.default_tier as PluginDefaultTiers | undefined,
      now: options.ingestNow,
      onChatChanged: options.onInboxChatChanged
    });
    this.gapTracker = new PluginGapTracker({
      db: options.db, registry: options.registry, instanceId: options.instanceId, runtime: this.runtime, clock: this.clock,
      stopped: () => this.stopped, history: (request, mode) => this.history(request, mode),
      onIssue: (error) => { this.health.issue("catch_up_failed", error); this.persist(); },
      catchUp: options.catchUp, catchUpDelayMs: options.catchUpDelayMs, onCatchUp: options.onCatchUp
    });
  }

  get running(): boolean {
    return this.current !== null;
  }

  snapshot(): PluginHealthSnapshot {
    return this.health.snapshot();
  }

  /** 预检（依赖、授权）后开始运行。预检失败时状态为 failed，不会自动重试。 */
  async start(): Promise<void> {
    if (!this.stopped) return;
    this.stopped = false;
    this.health.setEnabled(true);
    this.health.clearFailure();
    const missing = await missingRequirements(this.options.plugin);
    if (missing.length > 0) return this.fail("requires_missing", `missing required programs: ${missing.join(", ")}`);
    const check = this.options.plugin.manifest.auth?.check;
    if (check) {
      const result = await runPluginCommand(this.options.plugin, check, { env: hostBaseEnv(), timeoutMs: AUTH_CHECK_TIMEOUT_MS });
      if (result.status !== 0) return this.fail("auth_required", (result.stdout || result.stderr).split("\n")[0] ?? "");
    }
    if (this.stopped) return;
    if (this.runtime.mode === "stream") {
      this.gapTracker.recoverHostCrash();
      this.launchStream();
    }
    else void this.pollLoop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.clearTimer();
    this.gapTracker.cancel();
    const run = this.current;
    if (run) await this.stopRun(run);
    this.health.setEnabled(false);
    this.persist();
  }

  /** 跑一次 poll。上一次没结束时跳过并返回 null。 */
  async pollOnce(): Promise<PluginRunResult | null> {
    if (this.current) return null;
    const run = this.launch(false);
    if (!run) return null;
    const timeoutMs = this.runtime.timeout_ms ?? this.options.pollTimeoutMs ?? POLL_TIMEOUT_DEFAULT_MS;
    const timer = setTimeout(() => { void run.process.stop(POLL_STOP_GRACE_MS); }, timeoutMs);
    const result = await run.done.finally(() => clearTimeout(timer));
    this.current = null;
    const ok = result.exit.code === 0 && !result.exit.requested && !result.exit.error;
    if (ok && result.lastCursor !== "" && !result.cursorBlocked) this.saveCursor(result.lastCursor);
    if (!this.health.isFailed()) this.health.pollFinished(ok, ok ? "" : exitDescription(result, timeoutMs));
    this.persist();
    return result;
  }

  private async pollLoop(): Promise<void> {
    if (this.stopped) return;
    await this.pollOnce();
    if (this.stopped || this.health.isFailed()) return;
    const interval = this.options.pollIntervalMs ?? this.runtime.interval_ms!;
    this.timer = setTimeout(() => { this.timer = null; void this.pollLoop(); }, interval);
  }

  private launchStream(): void {
    if (this.stopped || this.current) return;
    const run = this.launch(true);
    if (!run) return;
    const startedAt = this.clock();
    this.gapTracker.reconnected(startedAt);
    void run.done.then((result) => this.onStreamExit(run, result, startedAt));
  }

  private onStreamExit(run: PluginRun, result: PluginRunResult, startedAt: number): void {
    if (this.current === run) this.current = null;
    this.gapTracker.disconnected(this.clock());
    if (this.stopped || this.health.isFailed()) return this.persist();
    const now = this.clock();
    if (now - startedAt >= (this.options.stableMs ?? STREAM_STABLE_MS)) {
      this.attempt = 0;
      this.health.stableReset();
    }
    const circuit = this.options.circuit ?? RESTART_CIRCUIT;
    this.restartTimes = this.restartTimes.filter((at) => now - at < circuit.windowMs);
    if (this.restartTimes.length >= circuit.maxRestarts) {
      return this.fail("circuit_open", `restarted ${this.restartTimes.length} times within ${circuit.windowMs}ms; last ${exitDescription(result)}`);
    }
    const backoff = this.options.backoffMs ?? STREAM_BACKOFF_MS;
    const delay = backoff[Math.min(this.attempt, backoff.length - 1)]!;
    this.attempt += 1;
    this.restartTimes.push(now);
    this.health.issue("run_failed", exitDescription(result));
    this.health.restartScheduled(now + delay, this.attempt);
    this.persist();
    this.timer = setTimeout(() => { this.timer = null; this.launchStream(); }, delay);
  }

  private launch(stream: boolean): PluginRun | null {
    const record = this.options.registry.get(this.options.instanceId);
    if (!record) {
      this.fail("plugin_missing", `plugin instance ${this.options.instanceId} is not installed`);
      return null;
    }
    let env: Record<string, string>;
    try {
      env = pluginEnv(this.options, record.settings, record.secret_refs, record.cursor);
    } catch (error) {
      this.fail("start_failed", error instanceof Error ? error.message : String(error));
      return null;
    }
    const run = new PluginRun({
      host: this.options.host, sink: this.sink, health: this.health, limiter: this.limiter,
      cwd: this.options.plugin.dir, command: this.options.plugin.manifest.source.command, env, keepStdinOpen: stream,
      callbacks: {
        onCursor: (cursor) => { if (stream) this.saveCursor(cursor); },
        onStatus: (state, detail) => {
          if (state !== "auth_required") return;
          this.fail("auth_required", detail);
          void this.stopRun(run);
        }
      }
    });
    this.current = run;
    this.persist();
    return run;
  }

  /** TD-2 6.1：读一个会话的历史并按 id 去重入库（origin = history，默认只当上下文）。 */
  async history(request: HistoryRequest, mode: SinkIngestMode = {}): Promise<HistoryResult> {
    let spec: ActionCommand;
    try {
      spec = this.actionCommand("history");
    } catch (error) {
      return { ok: false, error: errorText(error), ...EMPTY_COUNTS };
    }
    const result = await runHistory(this.options.host, spec, this.sink, request, mode);
    this.health.counters.events_stored += result.stored;
    this.health.counters.duplicates += result.duplicates;
    if (!result.ok) this.health.issue("history_failed", result.error);
    this.persist();
    return result;
  }

  /**
   * TD-2 6.2：调插件 send。只由 outbox 投递器调用（pluginOutbox.ts），调用前信封已校验。
   * 进程起来之前的错误抛 SendNotStarted（肯定没发出去）。
   */
  async send(request: SendRequest): Promise<SendOutcome> {
    let spec: ActionCommand;
    try {
      spec = this.actionCommand("send");
    } catch (error) {
      throw new SendNotStarted(errorText(error));
    }
    const outcome = await runSend(this.options.host, spec, request);
    if (outcome.kind !== "sent") this.health.issue("send_failed", `${outcome.kind}: ${outcome.reason}`);
    this.persist();
    return outcome;
  }

  /** 当前未补齐的断档区间（Inbox 页面提示用）。 */
  gaps(): PluginGap[] {
    return this.gapTracker.gaps();
  }

  /** TD-2 7.4：立即对已闭合的断档补拉。同一时间只跑一次；返回报告（没有可补的区间时为 null）。 */
  retryGap(start: string, end: string, chatId: number): Promise<CatchUpReport | null> {
    return this.gapTracker.retryGap(start, end, chatId);
  }

  catchUpNow(): Promise<CatchUpReport | null> {
    return this.gapTracker.catchUpNow();
  }

  /** 按附件 ref 取文件、查通讯录（personal-agent-experience 10.4 / 10.5）。 */
  media(ref: string, outDir: string): Promise<MediaResult> {
    return this.oneShot("media", (spec) => runMedia(this.options.host, spec, ref, outDir));
  }

  directory(keys: string[], groups?: string[]): Promise<DirectoryResult> {
    return this.oneShot("directory", (spec) => runDirectory(this.options.host, spec, keys, groups));
  }

  private oneShot<T>(kind: "media" | "directory", run: (spec: ActionCommand) => Promise<T | { ok: false; error: string }>): Promise<T | { ok: false; error: string }> {
    try { return run(this.actionCommand(kind)); } catch (error) { return Promise.resolve({ ok: false, error: errorText(error) }); }
  }

  private actionCommand(kind: ActionKind): ActionCommand {
    return pluginActionCommand(this.options, kind);
  }

  private stopRun(run: PluginRun): Promise<unknown> {
    const grace = this.runtime.mode === "stream" ? this.runtime.stop_grace_ms! : POLL_STOP_GRACE_MS;
    return run.process.stop(grace);
  }

  private saveCursor(cursor: string): void {
    this.options.registry.saveCursor(this.options.instanceId, cursor);
    this.health.counters.cursors_saved += 1;
  }

  private fail(reason: PluginFailReason, error: string): void {
    this.health.fail(reason, error);
    this.clearTimer();
    this.persist();
    this.options.onFailed?.(this.health.snapshot());
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private persist(): void {
    try {
      this.options.registry.saveHealth(this.options.instanceId, this.health.snapshot() as unknown as Record<string, unknown>);
    } catch { /* 实例可能已被卸载 */ }
  }
}

function exitDescription(result: PluginRunResult, timeoutMs?: number): string {
  const { exit } = result;
  if (exit.error) return `start error: ${exit.error}`;
  if (exit.requested && timeoutMs !== undefined) return `timed out after ${timeoutMs}ms`;
  return exit.signal ? `exited by signal ${exit.signal}` : `exited with code ${exit.code}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
