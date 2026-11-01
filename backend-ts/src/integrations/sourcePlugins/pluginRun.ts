/**
 * 一次插件进程运行：stdout → JSONL 切行 → 限流 → SourceEventSink；stderr 只留尾部。
 *
 * 游标规则（TD-2 5.3）：
 * - 本次运行里一旦有行因限流被丢弃或入库失败，之后的游标都不再保存（`cursorBlocked`），
 *   这样重启 / 下次 poll 从旧游标续传，丢掉的事件可以被补回（去重防重复）。
 * - 无效行与超长行是插件自己的错，重放也不会变好，不阻塞游标，只记诊断。
 */
import type { PluginHealthTracker } from "./pluginHealth.ts";
import { JsonlSplitter, LineRateLimiter, TailBuffer } from "./pluginLines.ts";
import type { PluginExit, PluginHost, PluginLaunch, PluginProcess } from "./localPluginHost.ts";
import type { PluginStatusState, SourceEventSink } from "./sourceEventSink.ts";

const STDERR_ERROR_RE = /\b(error|fatal|panic|exception|traceback)\b/i;

export type PluginRunCallbacks = {
  /** 一个可保存的游标：它之前的事件都已落库。stream 立即保存；poll 只记最后一个 */
  onCursor(cursor: string): void;
  onStatus(state: PluginStatusState, detail: string): void;
};

export type PluginRunResult = {
  exit: PluginExit;
  lastCursor: string;
  cursorBlocked: boolean;
};

export type PluginRunInput = Omit<PluginLaunch, "onStdout" | "onStderr"> & {
  host: PluginHost;
  sink: SourceEventSink;
  health: PluginHealthTracker;
  limiter: LineRateLimiter;
  callbacks: PluginRunCallbacks;
  stderrTailBytes?: number;
  maxLineBytes?: number;
};

export class PluginRun {
  readonly process: PluginProcess;
  readonly done: Promise<PluginRunResult>;
  private lastCursor = "";
  private cursorBlocked = false;
  private readonly stderr: TailBuffer;

  constructor(private readonly input: PluginRunInput) {
    this.stderr = new TailBuffer(input.stderrTailBytes ?? 4096);
    const splitter = new JsonlSplitter({
      line: (text) => this.handleLine(text),
      oversize: (bytes) => {
        input.health.counters.oversize_lines += 1;
        input.health.issue("oversize_line", `${bytes} bytes`);
      }
    }, input.maxLineBytes);
    this.process = input.host.launch({
      cwd: input.cwd,
      command: input.command,
      env: input.env,
      keepStdinOpen: input.keepStdinOpen,
      onStdout: (chunk) => splitter.push(chunk),
      onStderr: (chunk) => this.handleStderr(chunk)
    });
    input.health.started(this.process.pid);
    this.done = this.process.exited.then((exit) => {
      splitter.end();
      input.health.setStderrTail(this.stderr.text());
      input.health.exited(exit.code, exit.signal);
      return { exit, lastCursor: this.lastCursor, cursorBlocked: this.cursorBlocked };
    });
  }

  private handleLine(text: string): void {
    const { health, sink, limiter, callbacks } = this.input;
    if (!limiter.allow()) {
      health.counters.rate_dropped += 1;
      health.issue("rate_limited", "line rate limit exceeded");
      this.cursorBlocked = true;
      return;
    }
    const outcome = sink.handleLine(text);
    switch (outcome.kind) {
      case "event": {
        const result = outcome.result;
        if (result.status === "stored") {
          health.counters.events_stored += 1;
          if (result.selfCorrected) health.counters.self_corrected += 1;
        } else if (result.status === "duplicate") health.counters.duplicates += 1;
        else health.counters.excluded += 1;
        return;
      }
      case "cursor":
        if (this.cursorBlocked) return;
        this.lastCursor = outcome.cursor;
        callbacks.onCursor(outcome.cursor);
        return;
      case "status":
        health.setPluginStatus(outcome.state, outcome.detail);
        callbacks.onStatus(outcome.state, outcome.detail);
        return;
      case "invalid":
        health.counters.invalid_lines += 1;
        health.issue("invalid_line", outcome.reason);
        return;
      case "error":
        health.counters.ingest_errors += 1;
        health.issue("ingest_error", outcome.error);
        this.cursorBlocked = true;
    }
  }

  private handleStderr(chunk: Buffer): void {
    this.stderr.push(chunk);
    const text = chunk.toString("utf8");
    if (STDERR_ERROR_RE.test(text)) {
      const line = text.split("\n").find((item) => STDERR_ERROR_RE.test(item)) ?? "";
      this.input.health.issue("stderr_error", line.trim());
    }
  }
}
