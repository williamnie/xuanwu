import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { redactSensitiveText } from "../../util/redact.ts";
import { isSafeDevHostCommand } from "./hostShellDev.ts";
import { bt } from "../../i18n/text.ts";

/**
 * 玄武在中心所在机器（Mac mini）上跑 Shell 命令。
 * 只读命令直接跑；其余命令先生成一张待批卡，用户在 App 或网页批准后才执行（见 hostShellTool.ts）。
 */

export const HOST_SHELL_READ_ACTION = "host.shell_read";
export const HOST_SHELL_EXEC_ACTION = "host.shell_exec";
export const HOST_SHELL_DEFAULT_TIMEOUT_SECONDS = 120;
export const HOST_SHELL_MAX_TIMEOUT_SECONDS = 1800;
export const HOST_SHELL_MAX_COMMAND_CHARS = 8000;
const OUTPUT_LIMIT_CHARS = 32_000;
/** 这些环境变量会给 unzip / ffprobe 悄悄加选项（比如写日志文件）。 */
const QUIET_READ_ENV = { UNZIP: undefined, UNZIPOPT: undefined, ZIPINFO: undefined, FFREPORT: undefined };

export type HostShellRequest = { command: string; cwd: string; timeout_seconds: number };
export type HostShellResult = {
  command: string; cwd: string; exit_code: number | null; timed_out: boolean; duration_ms: number;
  stdout: string; stderr: string; stdout_truncated: boolean; stderr_truncated: boolean;
};

/** 只读白名单：程序 → 允许的子命令（undefined 表示任意参数都只读）。 */
const READ_ONLY_PROGRAMS: Record<string, readonly string[] | undefined> = {
  ls: undefined, pwd: undefined, whoami: undefined, id: undefined, uname: undefined, date: undefined,
  hostname: undefined, uptime: undefined, sw_vers: undefined, which: undefined, cat: undefined, head: undefined,
  tail: undefined, wc: undefined, file: undefined, stat: undefined, du: undefined, df: undefined, ps: undefined,
  grep: undefined, rg: undefined, find: undefined, tree: undefined, echo: undefined,
  git: ["status", "log", "diff", "show", "branch", "rev-parse", "remote", "describe", "ls-files"],
  brew: ["list", "info", "--version", "config", "outdated", "search"]
};
/** 这些程序只有查版本时算只读。 */
const VERSION_ONLY_PROGRAMS = new Set([
  "node", "bun", "npm", "npx", "pnpm", "yarn", "python", "python3", "pip", "pip3", "go", "cargo", "rustc",
  "java", "ruby", "deno", "flutter", "dart", "claude", "codex", "chrome-use", "xuanwu", "docker", "uv"
]);
const VERSION_FLAGS = new Set(["--version", "-v", "-V", "version", "--help", "-h"]);
const HELP_FLAGS = new Set(["--help", "-h"]);
/** 有只读子命令的工具：参数前缀完全匹配其中一条才算只读。 */
const READ_ONLY_PREFIXES: Record<string, readonly (readonly string[])[]> = {
  "chrome-use": [["extension", "status"], ["skills", "list"], ["skills", "get"], ["status"], ["doctor"]],
  dws: [
    ["schema"],
    ["chat", "+chat-messages"],
    ["chat", "messages"],
    ["chat", "list"],
    ["contact", "search"],
    ["contact", "get"],
    ["drive", "list"],
    ["doc", "read"],
    ["todo", "list"],
    ["calendar", "list"]
  ],
  xuanwu: [
    ["attachment", "get"],
    ["issue", "list"],
    ["issue", "get"],
    ["issue", "read"],
    ["status"]
  ]
};
/** 这些目录里的程序按名字认（安装脚本常放在 ~/.local/bin）；其他路径一律不认。 */
const TRUSTED_BIN_DIRS = ["/bin/", "/usr/bin/", "/usr/local/bin/", "/opt/homebrew/bin/", "~/.local/bin/", `${homedir()}/.local/bin/`];
/** 永远不能"以后都允许"：能执行任意代码或删改大量东西的程序。 */
const NEVER_ALWAYS_ALLOW = new Set([
  "sh", "bash", "zsh", "fish", "dash", "ksh", "csh", "tcsh", "sudo", "su", "doas", "env", "xargs", "eval", "exec", "nohup", "time",
  "rm", "rmdir", "dd", "mkfs", "diskutil", "chmod", "chown", "mv", "kill", "killall", "pkill", "launchctl", "systemctl", "crontab",
  "osascript", "python", "python3", "node", "bun", "deno", "perl", "ruby", "php", "lua", "npx", "bunx", "ssh", "scp", "git"
]);
const FIND_WRITE_FLAGS = /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/;
/** 读到这些路径就不算只读：内容可能是凭据，要用户点头才给模型看。 */
export const SENSITIVE_ARG = /(^|[\/._-])(\.ssh|\.aws|\.gnupg|\.netrc|\.env|keychain|credential|credentials|password|passwd|secret|secrets|token|tokens|auth|private[-_]?key|id_rsa|id_ed25519)([\/._-]|$)/i;
const SHELL_META = /[;&|<>`$(){}\\\n\r*?[\]!#]/;

export function normalizeHostShellRequest(input: { command?: unknown; cwd?: unknown; timeout_seconds?: unknown }): HostShellRequest {
  const command = typeof input.command === "string" ? input.command.trim() : "";
  if (!command) throw new Error(bt("b.pi.tools.hostShell.1"));
  if (command.length > HOST_SHELL_MAX_COMMAND_CHARS) throw new Error(bt("b.pi.tools.hostShell.2", { HOST_SHELL_MAX_COMMAND_CHARS }));
  const rawCwd = typeof input.cwd === "string" ? input.cwd.trim() : "";
  const cwd = rawCwd === "" || rawCwd === "~" ? homedir() : rawCwd.startsWith("~/") ? `${homedir()}${rawCwd.slice(1)}` : rawCwd;
  if (!isAbsolute(cwd)) throw new Error(bt("b.pi.tools.hostShell.3"));
  const timeout = Number(input.timeout_seconds);
  const timeout_seconds = Number.isFinite(timeout) && timeout > 0
    ? Math.min(Math.trunc(timeout), HOST_SHELL_MAX_TIMEOUT_SECONDS) : HOST_SHELL_DEFAULT_TIMEOUT_SECONDS;
  return { command, cwd, timeout_seconds };
}

/**
 * 引号外有没有 Shell 元字符。命令经 `$SHELL -lc` 执行：单引号里全是字面文字；双引号里只要没有 $ ` \ ! 也是字面文字。
 * 2026-11-19：原来对整串查，`rg -n --glob '*.ts' 'a|b'` 这种只读搜索也要批准，玄武在对话里卡了 10 分钟。
 */
export function hasUnquotedShellMeta(command: string): boolean {
  const unquoted = command.replace(/'[^']*'/g, "''").replace(/"[^"$`\\!]*"/g, '""');
  return SHELL_META.test(unquoted.replace(/''|""/g, ""));
}

/** 「常见开发命令」：构建、测试、检查，不改远端、不删东西（hostShellDev.ts）。 */
export function isSafeDevCommand(command: string): boolean {
  if (hasUnquotedShellMeta(command)) return false;
  const tokens = splitSimpleWords(command);
  if (!tokens?.length) return false;
  const program = programName(tokens[0]!);
  if (!program || tokens.slice(1).some(arg => SENSITIVE_ARG.test(arg))) return false;
  return isSafeDevHostCommand([program, ...tokens.slice(1)]);
}

/** 保守判断：单条简单命令、引号外无 Shell 元字符、程序和子命令在白名单里、不碰凭据路径。判不准一律算要批准。 */
export function isReadOnlyHostCommand(command: string): boolean {
  if (hasUnquotedShellMeta(command)) return false;
  const tokens = splitSimpleWords(command);
  if (!tokens || tokens.length === 0) return false;
  const [rawProgram, ...args] = tokens as [string, ...string[]];
  const program = programName(rawProgram);
  if (!program) return false;
  if (args.some(arg => SENSITIVE_ARG.test(arg))) return false;
  const prefixes = READ_ONLY_PREFIXES[program];
  // 查子命令帮助（如 xuanwu attachment get --help）算只读：帮助前只能是一到两个子命令词，不能带选项或参数值。
  if (prefixes && args.length >= 2 && args.length <= 3 && HELP_FLAGS.has(args.at(-1)!)
    && args.slice(0, -1).every(arg => /^[a-z][a-z0-9_+-]*$/i.test(arg))) return true;
  if (prefixes && args.length === 1 && VERSION_FLAGS.has(args[0]!)) return true;
  if (prefixes) return prefixes.some(prefix => prefix.every((word, index) => args[index] === word)) && !args.some(arg => /^--?(output|out|o|file|write)\b/.test(arg));
  if (VERSION_ONLY_PROGRAMS.has(program)) return args.length === 1 && VERSION_FLAGS.has(args[0]!);
  if (!(program in READ_ONLY_PROGRAMS)) return false;
  const subcommands = READ_ONLY_PROGRAMS[program];
  if (program === "find" && args.some(arg => FIND_WRITE_FLAGS.test(arg))) return false;
  // rg --pre 会对每个文件跑一个外部程序，不算只读。
  if (program === "rg" && args.some(arg => arg === "--pre" || arg.startsWith("--pre=") || arg.startsWith("--pre-glob"))) return false;
  if (program === "tree" && args.some(arg => arg === "-o" || arg.startsWith("-o"))) return false;
  if (program === "hostname" && args.some(arg => !arg.startsWith("-"))) return false;
  if (program === "date" && args.some(arg => !arg.startsWith("+") && arg !== "-u" && arg !== "-R")) return false;
  if (program === "git" && args.some(arg => arg === "-c" || arg.startsWith("--output") || arg.startsWith("--exec"))) return false;
  if (program === "git" && args[0] === "branch" && args.slice(1).some(arg => arg.startsWith("-") && !["-a", "-r", "-v", "-vv", "--list", "--show-current"].includes(arg))) return false;
  if (program === "git" && args[0] === "remote" && args.slice(1).some(arg => arg !== "-v")) return false;
  if (subcommands && (args.length === 0 || !subcommands.includes(args[0]!))) return false;
  return true;
}

/** 裸名字，或可信 bin 目录下的路径 → 程序名；其他路径返回 ""。 */
function programName(token: string): string {
  if (!token.includes("/")) return token;
  const dir = TRUSTED_BIN_DIRS.find(prefix => token.startsWith(prefix));
  const name = dir ? token.slice(dir.length) : "";
  return name && !name.includes("/") ? name : "";
}

/**
 * 能不能"以后都允许"：必须是单条简单命令（没有任何 Shell 元字符），程序在可信位置，且不在永远禁止的名单里。
 * 返回程序名；不能时返回 ""。
 */
export function alwaysAllowableProgram(command: string): string {
  if (hasUnquotedShellMeta(command)) return "";
  const tokens = splitSimpleWords(command);
  if (!tokens?.length) return "";
  const program = programName(tokens[0]!);
  if (!program || NEVER_ALWAYS_ALLOW.has(program)) return "";
  if (tokens.slice(1).some(arg => SENSITIVE_ARG.test(arg))) return "";
  return program;
}

/** 只认空白分隔和成对的单/双引号；遇到别的写法返回 undefined。 */
export function splitSimpleWords(command: string): string[] | undefined {
  const words: string[] = [];
  const pattern = /\s*(?:'([^']*)'|"([^"]*)"|([^\s'"]+))/gy;
  let match: RegExpExecArray | null;
  let consumed = 0;
  while ((match = pattern.exec(command)) !== null && match[0] !== "") {
    words.push(match[1] ?? match[2] ?? match[3] ?? "");
    consumed = pattern.lastIndex;
  }
  return command.slice(consumed).trim() === "" ? words : undefined;
}

/** 给了 argv 就不经 Shell，直接执行那个程序（hostShellVerifiedRead.ts 核对过的）。 */
export async function runHostShellCommand(request: HostShellRequest, signal?: AbortSignal, argv?: string[]): Promise<HostShellResult> {
  const started = Date.now();
  const shell = process.env.SHELL && isAbsolute(process.env.SHELL) ? process.env.SHELL : "/bin/sh";
  const child = Bun.spawn(argv ?? [shell, "-lc", request.command], {
    cwd: request.cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    env: { ...process.env, CI: "1", NONINTERACTIVE: "1", HOMEBREW_NO_AUTO_UPDATE: "1", ...(argv ? QUIET_READ_ENV : {}) }
  });
  let timedOut = false;
  const kill = () => { try { child.kill("SIGTERM"); setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* 已退出 */ } }, 3000); } catch { /* 已退出 */ } };
  const timer = setTimeout(() => { timedOut = true; kill(); }, request.timeout_seconds * 1000);
  signal?.addEventListener("abort", kill, { once: true });
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited
    ]);
    const out = clip(stdout), err = clip(stderr);
    return {
      command: request.command, cwd: request.cwd, exit_code: timedOut ? null : exitCode, timed_out: timedOut,
      duration_ms: Date.now() - started, stdout: out.text, stderr: err.text,
      stdout_truncated: out.truncated, stderr_truncated: err.truncated
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", kill);
  }
}

/** 保留开头和结尾：安装脚本的错误通常在最后。 */
function clip(text: string): { text: string; truncated: boolean } {
  const redacted = redactSensitiveText(text);
  if (redacted.length <= OUTPUT_LIMIT_CHARS) return { text: redacted, truncated: false };
  const half = Math.floor(OUTPUT_LIMIT_CHARS / 2);
  return { text: bt("b.pi.tools.hostShell.4", { value: redacted.slice(0, half), value2: redacted.length - OUTPUT_LIMIT_CHARS, value3: redacted.slice(-half) }), truncated: true };
}
