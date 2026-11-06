/**
 * TD-2 7.1 / 7.3 PluginSupervisor：每个已启用插件实例一个，负责起进程、读输出、重启、健康。
 *
 * poll：按间隔跑一次；上一次没结束时跳过本次；只有进程成功退出才保存本次最后一个游标。
 * stream：常驻；游标行在它之前的事件落库后立即保存；退出后按 5s → 15s → 1min → 5min 退避重启，
 *   连续稳定运行 10 分钟后退避清零；1 小时内重启 ≥ 10 次熔断为 failed；auth_required 停止重启。
 * history / send（TD-2 第 6 节）：一次性进程，与常驻进程互不影响；失败记 degraded。
 * 断档（TD-2 7.4）：stream 且 catch_up ≠ cursor 时，进程退出开区间、重新起进程闭区间；
 *   catch_up = history 时闭区间后延迟 catchUpDelayMs（等插件连上）再补拉。
 */
import { MEDIA_TIMEOUT_DEFAULT_MS, runMedia, type MediaResult } from "./pluginMedia.ts";
import { DIRECTORY_TIMEOUT_DEFAULT_MS, runDirectory, type DirectoryResult } from "./pluginDirectory.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { resolveSourceRuntime, type SourceRuntimeSettings } from "../../pi/intake/connectorManifestV1Source.ts";
import type { PluginDefaultTiers } from "../../pi/inbox/inboxTier.ts";
import type { CatalogPlugin } from "./pluginCatalog.ts";
import { hostBaseEnv, missingRequirements, runPluginCommand, settingsEnv } from "./pluginEnv.ts";
import { PluginHealthTracker, type PluginFailReason, type PluginHealthSnapshot } from "./pluginHealth.ts";
import { LineRateLimiter } from "./pluginLines.ts";
import type { PluginRegistry } from "./pluginRegistry.ts";
import { PluginRun, type PluginRunResult } from "./pluginRun.ts";
import type { PluginHost } from "./localPluginHost.ts";
import { SourceEventSink, type SinkIngestMode } from "./sourceEventSink.ts";
import {
  HISTORY_TIMEOUT_DEFAULT_MS, SEND_TIMEOUT_DEFAULT_MS, SendNotStarted, runHistory, runSend,
  type ActionCommand, type HistoryCounts, type HistoryRequest, type HistoryResult, type SendOutcome, type SendRequest
} from "./pluginActions.ts";
import {
  applyGapOutcomes, catchUpGaps, closeGap, openGap, parseGaps, pendingGaps,
  type CatchUpOptions, type CatchUpReport, type PluginGap
} from "./pluginGaps.ts";

export const STREAM_BACKOFF_MS = [5_000, 15_000, 60_000, 300_000];
export const STREAM_STABLE_MS = 10 * 60_000;
export const RESTART_CIRCUIT = { maxRestarts: 10, windowMs: 60 * 60_000 };
export const POLL_TIMEOUT_DEFAULT_MS = 10 * 60_000;
export const POLL_STOP_GRACE_MS = 5_000;
export const AUTH_CHECK_TIMEOUT_MS = 30_000;
/** 重新起进程后等多久再补拉（给插件连上渠道的时间，连接期间的消息也落在补拉窗口内） */
export const CATCH_UP_DELAY_MS = 30_000;

export type PluginSupervisorOptions = {
  db: RunnerDatabase;
  registry: PluginRegistry;
  instanceId: string;
  plugin: CatalogPlugin;
  host: PluginHost;
  resolveSecret?: (ref: string) => string;
  /** Inbox 会话因新消息变化时通知（SSE 推送） */
  onInboxChatChanged?: (inboxChatId: number) => void;
  backoffMs?: number[];
  stableMs?: number;
  circuit?: { maxRestarts: number; windowMs: number };
  linesPerSecond?: number;
  pollTimeoutMs?: number;
  /** 测试用：覆盖 manifest 的 poll 间隔（manifest 下限 10s） */
  pollIntervalMs?: number;
  clock?: () => number;
  /** 入库时钟上限；回放可传虚拟时钟 */
  ingestNow?: () => Date;
  /** 进入 failed 时调用（宿主据此进 Attention） */
  onFailed?: (snapshot: PluginHealthSnapshot) => void;
  /** 测试用：覆盖 manifest 的 history / send 超时 */
  historyTimeoutMs?: number;
  sendTimeoutMs?: number;
  catchUpDelayMs?: number;
  catchUp?: Partial<CatchUpOptions>;
  /** 每次补拉结束时调用（日志 / 测试） */
  onCatchUp?: (report: CatchUpReport) => void;
};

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
  private catchUpTimer: ReturnType<typeof setTimeout> | null = null;
  private catchUpRunning: Promise<CatchUpReport | null> | null = null;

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
      this.recoverHostCrashGap();
      this.launchStream();
    }
    else void this.pollLoop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.clearTimer();
    if (this.catchUpTimer) clearTimeout(this.catchUpTimer);
    this.catchUpTimer = null;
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
    this.onReconnected(startedAt);
    void run.done.then((result) => this.onStreamExit(run, result, startedAt));
  }

  private onStreamExit(run: PluginRun, result: PluginRunResult, startedAt: number): void {
    if (this.current === run) this.current = null;
    this.recordDisconnect(this.clock());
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
      env = this.buildEnv(record.settings, record.secret_refs, record.cursor);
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
    return parseGaps(this.options.registry.get(this.options.instanceId)?.gaps ?? []);
  }

  /** TD-2 7.4：立即对已闭合的断档补拉。同一时间只跑一次；返回报告（没有可补的区间时为 null）。 */
  catchUpNow(): Promise<CatchUpReport | null> {
    if (this.catchUpRunning) return this.catchUpRunning;
    if (this.runtime.catch_up !== "history" || pendingGaps(this.gaps()).length === 0) return Promise.resolve(null);
    this.catchUpRunning = this.runCatchUp().finally(() => { this.catchUpRunning = null; });
    return this.catchUpRunning;
  }

  private async runCatchUp(): Promise<CatchUpReport> {
    const { outcomes, report } = await catchUpGaps({
      db: this.options.db,
      source: this.options.instanceId,
      gaps: this.gaps(),
      now: this.clock,
      options: this.options.catchUp,
      history: (request, window) => this.stopped
        ? Promise.resolve({ ok: false as const, error: "supervisor stopped", ...EMPTY_COUNTS })
        : this.history(request, { allowPending: true, pendingWindow: window })
    });
    this.saveGaps(applyGapOutcomes(this.gaps(), outcomes, this.options.catchUp?.maxAttempts));
    if (report.failures > 0) this.health.issue("catch_up_failed", report.errors[0] ?? "");
    this.persist();
    this.options.onCatchUp?.(report);
    return report;
  }

  private tracksGaps(): boolean {
    return this.runtime.mode === "stream" && this.runtime.catch_up !== "cursor";
  }

  private recordDisconnect(at: number): void {
    if (!this.tracksGaps()) return;
    this.saveGaps(openGap(this.gaps(), new Date(at).toISOString()));
  }

  private onReconnected(at: number): void {
    if (!this.tracksGaps()) return;
    const { gaps, closed } = closeGap(this.gaps(), new Date(at).toISOString());
    if (closed) this.saveGaps(gaps);
    if (this.runtime.catch_up !== "history" || pendingGaps(gaps).length === 0) return;
    if (this.catchUpTimer) clearTimeout(this.catchUpTimer);
    this.catchUpTimer = setTimeout(() => {
      this.catchUpTimer = null;
      if (!this.stopped) void this.catchUpNow();
    }, this.options.catchUpDelayMs ?? CATCH_UP_DELAY_MS);
  }

  /** 宿主上次异常退出（没走 stop）：持久化健康仍是"在运行"，以那次快照时间为断开时间。 */
  private recoverHostCrashGap(): void {
    if (!this.tracksGaps()) return;
    const health = this.options.registry.get(this.options.instanceId)?.health ?? {};
    const at = typeof health.checked_at === "string" ? Date.parse(health.checked_at) : NaN;
    if (health.running === true && !Number.isNaN(at)) this.recordDisconnect(at);
  }

  private saveGaps(gaps: PluginGap[]): void {
    try {
      this.options.registry.saveGaps(this.options.instanceId, gaps);
    } catch { /* 实例可能已被卸载 */ }
  }

  /** 按附件 ref 取文件、查通讯录（personal-agent-experience 10.4 / 10.5）。 */
  media(ref: string, outDir: string): Promise<MediaResult> {
    return this.oneShot("media", (spec) => runMedia(this.options.host, spec, ref, outDir));
  }

  directory(keys: string[]): Promise<DirectoryResult> {
    return this.oneShot("directory", (spec) => runDirectory(this.options.host, spec, keys));
  }

  private oneShot<T>(kind: "media" | "directory", run: (spec: ActionCommand) => Promise<T | { ok: false; error: string }>): Promise<T | { ok: false; error: string }> {
    try { return run(this.actionCommand(kind)); } catch (error) { return Promise.resolve({ ok: false, error: errorText(error) }); }
  }

  private actionCommand(kind: "history" | "send" | "media" | "directory"): ActionCommand {
    const spec = this.options.plugin.manifest.source[kind];
    if (!spec) throw new Error(`plugin ${this.options.plugin.id} does not support ${kind}`);
    const record = this.options.registry.get(this.options.instanceId);
    if (!record) throw new Error(`plugin instance ${this.options.instanceId} is not installed`);
    const override = kind === "history" ? this.options.historyTimeoutMs : kind === "send" ? this.options.sendTimeoutMs : undefined;
    return {
      cwd: this.options.plugin.dir,
      command: spec.command,
      env: this.buildEnv(record.settings, record.secret_refs, ""),
      timeoutMs: override ?? spec.timeout_ms ?? (kind === "history" ? HISTORY_TIMEOUT_DEFAULT_MS : kind === "send" ? SEND_TIMEOUT_DEFAULT_MS : kind === "media" ? MEDIA_TIMEOUT_DEFAULT_MS : DIRECTORY_TIMEOUT_DEFAULT_MS)
    };
  }

  private buildEnv(settings: Parameters<typeof settingsEnv>[1], secretRefs: Record<string, string>, cursor: string): Record<string, string> {
    const secrets: Record<string, string> = {};
    for (const [key, ref] of Object.entries(secretRefs)) {
      if (!this.options.resolveSecret) throw new Error(`secret setting ${key} requires a secret store`);
      secrets[key] = this.options.resolveSecret(ref);
    }
    return {
      ...hostBaseEnv(),
      ...settingsEnv(this.options.plugin.manifest.settings ?? [], settings, secrets),
      XUANWU_CURSOR: cursor,
      XUANWU_SOURCE: this.options.instanceId
    };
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
