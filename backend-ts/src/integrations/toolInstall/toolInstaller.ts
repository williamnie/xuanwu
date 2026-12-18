/**
 * 一键安装第三方命令行工具（2026-12-17）：钉钉 dws、飞书 lark-cli、Claude 原生终端用的 herdr。
 *
 * - 只由用户在页面上点；安装来源写死在插件清单或代码里，不接受请求传入的包名或网址。
 * - 都装到用户目录 `~/.local`，不需要 root：npm 包用 `--prefix ~/.local`，官方脚本默认就装在 `~/.local/bin`。
 * - 后台运行、页面轮询进度；安装命令成功后还要现场检测到程序能用才算成功。
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bt } from "../../i18n/text.ts";
import { runBoundedProcess } from "../../util/boundedProcess.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { safeError } from "../../util/text.ts";
import { userLocalDir, whichOnPath } from "../../util/userBin.ts";

export const TOOL_INSTALL_TIMEOUT_MS = 10 * 60_000;
const SCRIPT_DOWNLOAD_TIMEOUT_MS = 30_000;
const SCRIPT_MAX_BYTES = 1024 * 1024;
const PROCESS_OUTPUT_LIMIT = 4 * 1024 * 1024;
const VIEW_OUTPUT_LIMIT = 8 * 1024;
/** 传给安装程序的环境：不带玄武自己的变量和密钥，只留基本项与代理设置。 */
const ENV_ALLOWLIST = [
  "PATH", "HOME", "LANG", "TZ", "TMPDIR",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy"
];

export type ToolInstallPlan =
  | { method: "npm"; package: string }
  | { method: "script"; url: string; env?: Record<string, string> };
export type ToolInstallView = {
  bin: string;
  state: "running" | "succeeded" | "failed";
  method: ToolInstallPlan["method"];
  version: string;
  output: string;
  started_at: string;
  finished_at: string;
};
/** 装完后的现场检测：`reason` 为空表示可用。 */
export type ToolInstallCheck = { version: string; reason: string };
export type ToolCommandResult = { status: number | null; output: string; error?: string };
export type ToolInstallRequest = {
  bin: string;
  plan: ToolInstallPlan;
  verify: () => Promise<ToolInstallCheck> | ToolInstallCheck;
  /** 检测通过后的收尾（重启插件、重新检测 Claude）；失败只记进输出，不改变安装结果。 */
  onInstalled?: () => Promise<void>;
  onFinished?: (view: ToolInstallView) => void;
};
export type ToolInstallerDeps = {
  run?: (argv: string[], env: Record<string, string>, cwd: string) => Promise<ToolCommandResult>;
  download?: (url: string) => Promise<string>;
  which?: (bin: string) => string | null;
  now?: () => Date;
};

export class ToolInstaller {
  private readonly views = new Map<string, ToolInstallView>();
  private readonly jobs = new Map<string, Promise<void>>();

  constructor(private readonly deps: ToolInstallerDeps = {}) {}

  get(bin: string): ToolInstallView | null {
    return this.views.get(bin) ?? null;
  }

  /** 发起安装（后台运行）；已在安装时返回当前进度。 */
  start(request: ToolInstallRequest): ToolInstallView {
    const { bin, plan } = request;
    const existing = this.views.get(bin);
    if (existing?.state === "running") return existing;
    const view: ToolInstallView = {
      bin, state: "running", method: plan.method, version: "", output: `$ ${displayCommand(plan)}\n`, started_at: this.iso(), finished_at: ""
    };
    this.views.set(bin, view);
    this.jobs.set(bin, this.install(request, view).finally(() => this.jobs.delete(bin)));
    return view;
  }

  /** 测试用：等正在进行的安装结束。 */
  async settle(): Promise<void> {
    await Promise.all([...this.jobs.values()]);
  }

  private async install(request: ToolInstallRequest, view: ToolInstallView): Promise<void> {
    let ok = false;
    try {
      const result = await this.execute(request.plan);
      append(view, result.output);
      if (result.status !== 0) {
        append(view, result.error || bt("b.integrations.toolInstall.1", { value: result.status ?? "-" }));
      } else {
        const check = await request.verify();
        view.version = check.version;
        ok = check.reason === "";
        if (!ok) append(view, check.reason);
      }
    } catch (error) {
      append(view, safeError(error));
    }
    if (ok && request.onInstalled) {
      await request.onInstalled().catch((error) => append(view, safeError(error)));
    }
    view.state = ok ? "succeeded" : "failed";
    view.finished_at = this.iso();
    request.onFinished?.(view);
  }

  private async execute(plan: ToolInstallPlan): Promise<ToolCommandResult> {
    const env = installEnv();
    const run = this.deps.run ?? runInstallCommand;
    const cwd = await mkdtemp(join(tmpdir(), "xuanwu-install-"));
    try {
      if (plan.method === "npm") {
        const npm = (this.deps.which ?? whichOnPath)("npm");
        if (!npm) return { status: null, output: "", error: bt("b.integrations.toolInstall.2") };
        // 新版 npm 默认拦安装脚本，而 lark-cli 靠它下载本体；只放行这一个包，旧版 npm 会忽略这个参数。
        return await run([npm, "install", "-g", "--prefix", userLocalDir(), "--no-fund", "--no-audit", `--allow-scripts=${plan.package}`, `${plan.package}@latest`], env, cwd);
      }
      const script = join(cwd, "install.sh");
      await writeFile(script, await (this.deps.download ?? downloadScript)(plan.url), { mode: 0o600 });
      return await run(["/bin/sh", script], { ...env, ...plan.env }, cwd);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }

  private iso(): string {
    return (this.deps.now?.() ?? new Date()).toISOString();
  }
}

/** 下载完整后再执行，避免 `curl | sh` 在断线时跑半截脚本；网址只来自清单或代码。 */
export async function downloadScript(url: string, fetcher: typeof fetch = fetch): Promise<string> {
  const response = await fetcher(url, { signal: AbortSignal.timeout(SCRIPT_DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(bt("b.integrations.toolInstall.3", { url, status: response.status }));
  // 重定向也必须留在 https。
  if (response.url && !response.url.startsWith("https://")) throw new Error(bt("b.integrations.toolInstall.4", { url }));
  const text = await response.text();
  if (!text.startsWith("#!") || text.length > SCRIPT_MAX_BYTES) throw new Error(bt("b.integrations.toolInstall.4", { url }));
  return text;
}

function displayCommand(plan: ToolInstallPlan): string {
  if (plan.method === "npm") return `npm install -g --prefix ~/.local --allow-scripts=${plan.package} ${plan.package}@latest`;
  const env = Object.entries(plan.env ?? {}).map(([key, value]) => `${key}=${value} `).join("");
  return `curl -fsSL ${plan.url} | ${env}sh`;
}

function installEnv(source: Record<string, string | undefined> = process.env): Record<string, string> {
  return Object.fromEntries(ENV_ALLOWLIST.flatMap((name) => source[name] === undefined ? [] : [[name, String(source[name])]]));
}

async function runInstallCommand(argv: string[], env: Record<string, string>, cwd: string): Promise<ToolCommandResult> {
  const result = await runBoundedProcess({
    command: argv[0]!, args: argv.slice(1), cwd, env, input: "",
    stdoutLimit: PROCESS_OUTPUT_LIMIT, stderrLimit: PROCESS_OUTPUT_LIMIT, timeoutMs: TOOL_INSTALL_TIMEOUT_MS
  });
  return { status: result.error ? null : result.status, output: [result.stdout, result.stderr].filter(Boolean).join("\n"), error: result.error?.message };
}

/** 去掉颜色与进度条（`\r` 覆盖的行只留最后一次），脱敏后只保留结尾。 */
function append(view: ToolInstallView, text: string): void {
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\r\n/g, "\n").replace(/[^\n]*\r/g, "").trim();
  if (!plain) return;
  view.output = `${view.output}${redactSensitiveText(plain)}\n`.slice(-VIEW_OUTPUT_LIMIT);
}
