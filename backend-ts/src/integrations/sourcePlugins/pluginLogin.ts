/**
 * TD-2 4.3 `auth.login`：交互式登录（链接、设备码）。宿主只起进程、收集输出，脱敏后给页面展示；
 * 凭据由插件背后的程序自己保管，玄武不读也不存。
 *
 * - 每个插件实例同时只有一个登录进程；再次发起会先结束旧的。
 * - 进程在独立进程组里运行，超时（默认 10 分钟）后整组 SIGKILL。
 * - 输出只保留最后 4KB，去掉终端控制序列后经脱敏注册表处理。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { redactSensitiveText } from "../../util/redact.ts";
import type { CatalogPlugin } from "./pluginCatalog.ts";
import { hostBaseEnv, resolvePluginCommand } from "./pluginEnv.ts";
import { bt } from "../../i18n/text.ts";

export const LOGIN_TIMEOUT_MS = 10 * 60_000;
export const LOGIN_OUTPUT_LIMIT = 4 * 1024;
/** 发起登录后最多等这么久再返回，让页面第一次就能拿到链接或设备码。 */
export const LOGIN_FIRST_OUTPUT_WAIT_MS = 5_000;

export type PluginLoginState = "running" | "succeeded" | "failed";
export type PluginLoginView = {
  state: PluginLoginState;
  output: string;
  started_at: string;
  finished_at: string;
  exit_code: number | null;
};

type LoginSession = {
  child: ChildProcess | null;
  output: string;
  state: PluginLoginState;
  startedAt: string;
  finishedAt: string;
  exitCode: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  firstOutput: Promise<void>;
  settleFirst: () => void;
};

export class PluginLoginSessions {
  private readonly sessions = new Map<string, LoginSession>();

  constructor(private readonly options: { timeoutMs?: number; firstOutputWaitMs?: number; now?: () => Date } = {}) {}

  get(id: string): PluginLoginView | null {
    const session = this.sessions.get(id);
    return session ? view(session) : null;
  }

  /** 发起登录；返回首段输出（或进程已结束时的结果）。 */
  async start(id: string, plugin: CatalogPlugin): Promise<PluginLoginView> {
    const login = plugin.manifest.auth?.login;
    if (!login) throw new Error(`plugin ${plugin.id} has no auth.login`);
    this.cancel(id);
    let settleFirst = () => {};
    const firstOutput = new Promise<void>((resolve) => { settleFirst = resolve; });
    const session: LoginSession = {
      child: null, output: "", state: "running", startedAt: this.now().toISOString(), finishedAt: "", exitCode: null,
      timer: null, firstOutput, settleFirst
    };
    this.sessions.set(id, session);
    const grouped = process.platform !== "win32";
    try {
      const resolved = resolvePluginCommand(login.executable, hostBaseEnv());
      session.child = spawn(resolved.executable, login.args ?? [], {
        cwd: plugin.dir, env: resolved.env, detached: grouped, shell: false, stdio: ["ignore", "pipe", "pipe"]
      });
    } catch (error) {
      this.finish(session, null, bt("b.integrations.sourcePlugins.pluginLogin.1", { value: error instanceof Error ? error.message : String(error) }));
      return view(session);
    }
    const child = session.child;
    const append = (chunk: Buffer) => {
      session.output = (session.output + chunk.toString("utf8")).slice(-LOGIN_OUTPUT_LIMIT * 2);
      if (session.output.trim() !== "") session.settleFirst();
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    child.on("error", (error) => this.finish(session, null, bt("b.integrations.sourcePlugins.pluginLogin.2", { message: error.message })));
    child.on("close", (code) => this.finish(session, code));
    session.timer = setTimeout(() => {
      killGroup(child, grouped);
      this.finish(session, null, bt("b.integrations.sourcePlugins.pluginLogin.3"));
    }, this.options.timeoutMs ?? LOGIN_TIMEOUT_MS);
    await Promise.race([firstOutput, Bun.sleep(this.options.firstOutputWaitMs ?? LOGIN_FIRST_OUTPUT_WAIT_MS)]);
    return view(session);
  }

  cancel(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    if (session.state === "running" && session.child) {
      killGroup(session.child, process.platform !== "win32");
      this.finish(session, null, bt("b.integrations.sourcePlugins.pluginLogin.4"));
    }
    this.sessions.delete(id);
  }

  stopAll(): void {
    for (const id of [...this.sessions.keys()]) this.cancel(id);
  }

  private finish(session: LoginSession, code: number | null, note = ""): void {
    if (session.state !== "running") return;
    if (session.timer) clearTimeout(session.timer);
    session.timer = null;
    session.exitCode = code;
    session.state = code === 0 ? "succeeded" : "failed";
    session.finishedAt = this.now().toISOString();
    if (note) session.output = `${session.output}${session.output.endsWith("\n") || session.output === "" ? "" : "\n"}${note}`;
    session.settleFirst();
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }
}

/** 页面展示用：去掉终端控制序列、脱敏、只留最后 4KB。 */
export function visibleLoginOutput(text: string): string {
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\r(?!\n)/g, "\n");
  return redactSensitiveText(plain).slice(-LOGIN_OUTPUT_LIMIT);
}

function view(session: LoginSession): PluginLoginView {
  return {
    state: session.state,
    output: visibleLoginOutput(session.output),
    started_at: session.startedAt,
    finished_at: session.finishedAt,
    exit_code: session.exitCode
  };
}

function killGroup(child: ChildProcess, grouped: boolean): void {
  try {
    if (grouped && child.pid) process.kill(-child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch {
    // 进程已退出
  }
}
