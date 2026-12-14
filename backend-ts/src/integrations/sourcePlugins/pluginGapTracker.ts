/**
 * 断档跟踪与补拉（TD-2 7.4），从 PluginSupervisor 拆出：stream 且 catch_up ≠ cursor 时，进程退出开区间、
 * 重新起进程闭区间；catch_up = history 时闭区间后延迟 catchUpDelayMs（等插件连上）再补拉。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import type { SourceRuntimeSettings } from "../../pi/intake/connectorManifestV1Source.ts";
import type { HistoryRequest, HistoryResult } from "./pluginActions.ts";
import {
  applyGapOutcomes, catchUpGaps, closeGap, openGap, parseGaps, pendingGaps,
  type CatchUpOptions, type CatchUpReport, type PluginGap
} from "./pluginGaps.ts";
import type { PluginRegistry } from "./pluginRegistry.ts";
import type { SinkIngestMode } from "./sourceEventSink.ts";

export const CATCH_UP_DELAY_MS = 30_000;

export type GapTrackerDeps = {
  db: RunnerDatabase;
  registry: PluginRegistry;
  instanceId: string;
  runtime: SourceRuntimeSettings;
  clock: () => number;
  stopped: () => boolean;
  history: (request: HistoryRequest, mode: SinkIngestMode) => Promise<HistoryResult>;
  onIssue: (error: string) => void;
  catchUp?: Partial<CatchUpOptions>;
  catchUpDelayMs?: number;
  onCatchUp?: (report: CatchUpReport) => void;
};

export class PluginGapTracker {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<CatchUpReport | null> | null = null;

  constructor(private readonly deps: GapTrackerDeps) {}

  gaps(): PluginGap[] {
    return parseGaps(this.deps.registry.get(this.deps.instanceId)?.gaps ?? []);
  }

  catchUpNow(): Promise<CatchUpReport | null> {
    if (this.running) return this.running;
    if (this.deps.runtime.catch_up !== "history" || pendingGaps(this.gaps()).length === 0) return Promise.resolve(null);
    this.running = this.runCatchUp().finally(() => { this.running = null; });
    return this.running;
  }

  retryGap(start: string, end: string, chatId: number): Promise<CatchUpReport | null> {
    const gap = this.gaps().find(item => item.start === start && item.end === end && item.end);
    if (this.running || !gap || this.deps.runtime.catch_up !== "history") return Promise.resolve(null);
    this.running = this.runCatchUp([gap], chatId).finally(() => { this.running = null; });
    return this.running;
  }

  /** 进程退出：开一个断档区间。 */
  disconnected(at: number): void {
    if (!this.tracks()) return;
    this.save(openGap(this.gaps(), new Date(at).toISOString()));
  }

  /** 进程重新起来：闭合区间，需要时安排补拉。 */
  reconnected(at: number): void {
    if (!this.tracks()) return;
    const { gaps, closed } = closeGap(this.gaps(), new Date(at).toISOString());
    if (closed) this.save(gaps);
    if (this.deps.runtime.catch_up !== "history" || pendingGaps(gaps).length === 0) return;
    this.cancel();
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.deps.stopped()) void this.catchUpNow();
    }, this.deps.catchUpDelayMs ?? CATCH_UP_DELAY_MS);
  }

  /** 宿主上次异常退出（没走 stop）：持久化健康仍是"在运行"，以那次快照时间为断开时间。 */
  recoverHostCrash(): void {
    if (!this.tracks()) return;
    const health = this.deps.registry.get(this.deps.instanceId)?.health ?? {};
    const at = typeof health.checked_at === "string" ? Date.parse(health.checked_at) : NaN;
    if (health.running === true && !Number.isNaN(at)) this.disconnected(at);
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async runCatchUp(gaps = this.gaps(), requiredChatId?: number): Promise<CatchUpReport> {
    const failedHistory = { ok: false as const, error: "supervisor stopped", stored: 0, pending: 0, duplicates: 0, excluded: 0, invalid: 0, errors: 0 };
    const { outcomes, report } = await catchUpGaps({
      db: this.deps.db,
      source: this.deps.instanceId,
      gaps, requiredChatId,
      now: this.deps.clock,
      options: this.deps.catchUp,
      history: (request, window) => this.deps.stopped()
        ? Promise.resolve(failedHistory)
        : this.deps.history(request, { allowPending: true, pendingWindow: window })
    });
    const next = applyGapOutcomes(this.gaps(), outcomes, this.deps.catchUp?.maxAttempts, this.deps.clock());
    if (requiredChatId !== undefined) this.deps.registry.saveGaps(this.deps.instanceId, next);
    else this.save(next);
    if (report.failures > 0) this.deps.onIssue(report.errors[0] ?? "");
    this.deps.onCatchUp?.(report);
    return report;
  }

  private tracks(): boolean {
    return this.deps.runtime.mode === "stream" && this.deps.runtime.catch_up !== "cursor";
  }

  private save(gaps: PluginGap[]): void {
    try {
      this.deps.registry.saveGaps(this.deps.instanceId, gaps);
    } catch { /* 实例可能已被卸载 */ }
  }
}
