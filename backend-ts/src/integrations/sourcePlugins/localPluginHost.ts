/**
 * TD-2 7.1 / 7.2 LocalPluginHost：在中心机器上起插件进程。
 * 独立进程组；停止序列为 关 stdin → 进程组 SIGTERM → 等 grace → 进程组 SIGKILL。
 * 长连接客户端要靠正常退出去服务端取消订阅，所以先给机会正常退出。
 */
import { spawn, type ChildProcess } from "node:child_process";
import type { CliCommandTemplate } from "../../pi/intake/cliConnectorManifest.ts";

export type PluginExit = {
  code: number | null;
  signal: string | null;
  /** 启动失败等进程级错误 */
  error?: string;
  /** 停止序列走到了 SIGKILL */
  killed: boolean;
  /** 由宿主发起的停止（stop / 超时） */
  requested: boolean;
};

export type PluginLaunch = {
  cwd: string;
  command: CliCommandTemplate;
  env: Record<string, string>;
  /** poll 不需要 stdin，启动后立即关闭；stream 保持打开，停止时先关 stdin */
  keepStdinOpen: boolean;
  /** 一次性命令（history / send）：写入 stdin 后关闭；用户数据只经 stdin 传（TD-2 12 第 7 条） */
  input?: string;
  onStdout(chunk: Buffer): void;
  onStderr(chunk: Buffer): void;
};

export interface PluginProcess {
  readonly pid: number;
  /** 进程退出且 stdout/stderr 读完后兑现 */
  readonly exited: Promise<PluginExit>;
  stop(graceMs: number): Promise<PluginExit>;
}

export interface PluginHost {
  launch(spec: PluginLaunch): PluginProcess;
}

const GROUPED = process.platform !== "win32";

export class LocalPluginHost implements PluginHost {
  launch(spec: PluginLaunch): PluginProcess {
    return new LocalPluginProcess(spec);
  }
}

class LocalPluginProcess implements PluginProcess {
  readonly exited: Promise<PluginExit>;
  private readonly child: ChildProcess | null;
  private settled = false;
  private killed = false;
  private requested = false;
  private stopping: Promise<PluginExit> | null = null;
  private resolveExit!: (exit: PluginExit) => void;

  constructor(spec: PluginLaunch) {
    this.exited = new Promise((resolve) => { this.resolveExit = resolve; });
    let child: ChildProcess | null = null;
    try {
      child = spawn(resolveExecutable(spec.command.executable), spec.command.args ?? [], {
        cwd: spec.cwd, env: spec.env, detached: GROUPED, shell: false, stdio: ["pipe", "pipe", "pipe"]
      });
    } catch (error) {
      this.finish({ code: null, signal: null, error: message(error) });
    }
    this.child = child;
    if (!child) return;
    child.stdout?.on("data", (chunk: Buffer) => spec.onStdout(chunk));
    child.stderr?.on("data", (chunk: Buffer) => spec.onStderr(chunk));
    child.stdin?.on("error", () => { /* 插件不读 stdin 时关闭会 EPIPE，忽略 */ });
    child.on("error", (error) => {
      // spawn 失败（如 ENOENT）不会触发 close。
      if (child.pid === undefined) this.finish({ code: null, signal: null, error: message(error) });
    });
    // 主进程退出后清理进程组里遗留的子进程，否则它们持有的管道会让 close 永远不来。
    child.on("exit", () => this.signalGroup("SIGKILL"));
    child.on("close", (code, signal) => this.finish({ code, signal }));
    if (spec.input !== undefined) child.stdin?.end(spec.input);
    else if (!spec.keepStdinOpen) child.stdin?.end();
  }

  get pid(): number {
    return this.child?.pid ?? 0;
  }

  stop(graceMs: number): Promise<PluginExit> {
    if (this.settled) return this.exited;
    this.stopping ??= this.runStop(graceMs);
    return this.stopping;
  }

  private async runStop(graceMs: number): Promise<PluginExit> {
    this.requested = true;
    this.child?.stdin?.end();
    this.signalGroup("SIGTERM");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const graceful = await Promise.race([
      this.exited.then(() => true),
      new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), graceMs); })
    ]);
    clearTimeout(timer);
    if (!graceful) {
      this.killed = true;
      this.signalGroup("SIGKILL");
    }
    return this.exited;
  }

  private signalGroup(signal: NodeJS.Signals): void {
    const pid = this.child?.pid;
    if (!pid) return;
    try {
      if (GROUPED) process.kill(-pid, signal);
      else this.child?.kill(signal);
    } catch { /* 进程组可能已经不存在 */ }
  }

  private finish(exit: Omit<PluginExit, "killed" | "requested">): void {
    if (this.settled) return;
    this.settled = true;
    this.resolveExit({ ...exit, killed: this.killed, requested: this.requested });
  }
}

/**
 * 官方插件脚本用 Bun（TD-2 第 11 节）。宿主本身跑在 bun 上时直接用同一个 bun，
 * 不依赖最小环境里的 PATH，也保证插件与宿主同一版本。
 */
export function resolveExecutable(executable: string): string {
  if (executable !== "bun") return executable;
  return /(^|[\\/])bun(\.exe)?$/.test(process.execPath) ? process.execPath : executable;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
