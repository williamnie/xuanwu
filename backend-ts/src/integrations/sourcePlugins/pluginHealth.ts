/**
 * TD-2 7.3 健康五态，按 ADR-0064 ConnectorHealth 的形状输出，附带插件运行时的诊断字段。
 *
 * - disabled：未启用
 * - failed：重启熔断、未授权、依赖缺失（需要人处理，不再自动重启）
 * - disconnected：stream 进程退出正在退避重启
 * - degraded：有无效行、超长行、限流丢弃、stderr 报错、入库失败，poll 最近一次失败，或 history / send / 断档补拉最近失败
 * - healthy：stream 进程在运行 / poll 最近一次成功，且没有降级条件
 *
 * stream 的降级条件在 DEGRADED_WINDOW_MS 内有效；poll 每次运行开始时清空。
 */
import type { ConnectorHealth } from "../channelConnectorContracts.ts";
import { redactSensitiveText } from "../../util/redact.ts";

export type PluginHealthState = ConnectorHealth["state"];
export type PluginIssueKind =
  | "invalid_line" | "oversize_line" | "rate_limited" | "stderr_error" | "ingest_error" | "run_failed"
  | "history_failed" | "send_failed" | "catch_up_failed";
export type PluginFailReason = "circuit_open" | "auth_required" | "requires_missing" | "plugin_missing" | "start_failed";

export const DEGRADED_WINDOW_MS = 10 * 60_000;

export type PluginCounters = {
  events_stored: number; duplicates: number; excluded: number; self_corrected: number;
  invalid_lines: number; oversize_lines: number; rate_dropped: number; ingest_errors: number;
  cursors_saved: number; runs: number; restarts: number;
};

export type PluginHealthSnapshot = ConnectorHealth & {
  reason: string;
  mode: "stream" | "poll";
  running: boolean;
  pid: number;
  plugin_status: string;
  stderr_tail: string;
  issues: Partial<Record<PluginIssueKind, { at: string; detail: string }>>;
  counters: PluginCounters;
  last_started_at: string;
  last_exit: { code: number | null; signal: string | null; at: string } | null;
  last_success_at: string;
  next_restart_at: string;
};

const emptyCounters = (): PluginCounters => ({
  events_stored: 0, duplicates: 0, excluded: 0, self_corrected: 0, invalid_lines: 0, oversize_lines: 0,
  rate_dropped: 0, ingest_errors: 0, cursors_saved: 0, runs: 0, restarts: 0
});

export class PluginHealthTracker {
  readonly counters = emptyCounters();
  private enabled = true;
  private failed: { reason: PluginFailReason; error: string } | null = null;
  private running = false;
  private pid = 0;
  private waitingRestart = "";
  private reconnectAttempts = 0;
  private pluginStatus = "";
  private stderrTail = "";
  private lastError = "";
  private lastStartedAt = "";
  private lastSuccessAt = "";
  private lastExit: PluginHealthSnapshot["last_exit"] = null;
  private issues = new Map<PluginIssueKind, { at: number; detail: string }>();

  constructor(private readonly mode: "stream" | "poll", private readonly clock: () => number = Date.now) {}

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  started(pid: number): void {
    this.running = true;
    this.pid = pid;
    this.waitingRestart = "";
    this.lastStartedAt = this.iso();
    this.counters.runs += 1;
    if (this.mode === "poll") this.issues.clear();
  }

  exited(code: number | null, signal: string | null): void {
    this.running = false;
    this.pid = 0;
    this.lastExit = { code, signal, at: this.iso() };
  }

  pollFinished(ok: boolean, error = ""): void {
    if (ok) this.lastSuccessAt = this.iso();
    else this.issue("run_failed", error);
  }

  restartScheduled(at: number, attempts: number): void {
    this.waitingRestart = new Date(at).toISOString();
    this.reconnectAttempts = attempts;
    this.counters.restarts += 1;
  }

  stableReset(): void {
    this.reconnectAttempts = 0;
  }

  fail(reason: PluginFailReason, error = ""): void {
    this.failed = { reason, error: redactSensitiveText(error) };
    this.waitingRestart = "";
    if (error) this.lastError = this.failed.error;
  }

  clearFailure(): void {
    this.failed = null;
  }

  isFailed(): boolean {
    return this.failed !== null;
  }

  issue(kind: PluginIssueKind, detail = ""): void {
    const clean = redactSensitiveText(detail).slice(0, 500);
    this.issues.set(kind, { at: this.clock(), detail: clean });
    if (clean) this.lastError = `${kind}: ${clean}`;
  }

  setPluginStatus(state: string, detail: string): void {
    this.pluginStatus = detail ? `${state}: ${redactSensitiveText(detail)}` : state;
  }

  setStderrTail(text: string): void {
    this.stderrTail = redactSensitiveText(text);
  }

  state(): PluginHealthState {
    if (!this.enabled) return "disabled";
    if (this.failed) return "failed";
    if (this.mode === "stream" && !this.running && this.waitingRestart !== "") return "disconnected";
    return this.activeIssues().length > 0 ? "degraded" : "healthy";
  }

  snapshot(): PluginHealthSnapshot {
    const issues: PluginHealthSnapshot["issues"] = {};
    for (const [kind, value] of this.activeIssues()) issues[kind] = { at: new Date(value.at).toISOString(), detail: value.detail };
    return {
      checked_at: this.iso(),
      last_error: this.failed?.error || this.lastError,
      reconnect_attempts: this.reconnectAttempts,
      state: this.state(),
      reason: this.failed?.reason ?? (this.state() === "disconnected" ? "restarting" : ""),
      mode: this.mode,
      running: this.running,
      pid: this.pid,
      plugin_status: this.pluginStatus,
      stderr_tail: this.stderrTail,
      issues,
      counters: { ...this.counters },
      last_started_at: this.lastStartedAt,
      last_exit: this.lastExit,
      last_success_at: this.lastSuccessAt,
      next_restart_at: this.waitingRestart
    };
  }

  private activeIssues(): Array<[PluginIssueKind, { at: number; detail: string }]> {
    const now = this.clock();
    return [...this.issues].filter(([, value]) => this.mode === "poll" || now - value.at < DEGRADED_WINDOW_MS);
  }

  private iso(): string {
    return new Date(this.clock()).toISOString();
  }
}
