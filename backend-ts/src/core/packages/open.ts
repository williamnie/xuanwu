import { spawn, spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";

export type Env = Record<string, string>;
export interface Running {
  /** 主进程退了就算完；留在后台的服务不等。 */
  done: Promise<{ code: number | null; stopped: boolean }>;
  /** 输出的头尾。太长时中间略去，全文在 file 里。 */
  output(): string;
  /** 连它生出来的、躲到后台的一起停，返回还剩几个。 */
  stop(): Promise<number>;
}

/** 输出太长时，头尾各给这么多字节。 */
const KEEP = 16_000;
/** 每条命令在环境变量里带一个记号，躲开进程组的也找得到。 */
const MARK = "XW_RUN";
/** 主人的登录环境隔一阵重新拿一次：装了新程序，PATH 会变。 */
const FRESH = 10 * 60_000;

let known: { at: number; env: Promise<Env> } | undefined;
/** 主人自己开终端时有的环境变量。后台服务的 PATH 是不全的，装好的程序会找不到。 */
export function loginEnv(): Promise<Env> {
  if (!known || Date.now() - known.at > FRESH) known = { at: Date.now(), env: readLogin() };
  return known.env;
}
async function readLogin(): Promise<Env> {
  const base = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  const cut = crypto.randomUUID();
  const got = await new Promise<string>(yes => {
    let text = "";
    const child = spawn(process.env.SHELL || userInfo().shell || "/bin/bash", ["-lic", `printf %s ${cut}; env -0; printf %s ${cut}`], { stdio: ["ignore", "pipe", "ignore"], detached: true, cwd: homedir(), env: base });
    child.stdout.setEncoding("utf8").on("data", (part: string) => { text += part; });
    const timer = setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* 已经退了 */ } }, 10_000);
    child.on("error", () => { clearTimeout(timer); yes(""); });
    child.on("close", () => { clearTimeout(timer); yes(text); });
  });
  const own = Object.fromEntries((got.split(cut)[1] ?? "").split("\0").filter(Boolean).map(line => { const at = line.indexOf("="); return [line.slice(0, at), line.slice(at + 1)]; }));
  // 启动时补进来的目录（一键装的工具）接在后面。
  const path = [...new Set([...(own.PATH ?? "").split(":"), ...(base.PATH ?? "").split(":")].filter(Boolean))].join(":");
  return { ...base, ...own, PATH: path };
}

const clean = (env: Env): Env => Object.fromEntries(Object.entries(env).filter(([key]) => !/^(XUANWU_|XW_|GMAIL_)/.test(key) && !["_", "PWD", "OLDPWD", "SHLVL"].includes(key)));

/**
 * 把玄武自己的目录藏起来：返回的几个词放在命令前面，那条命令和它生出来的都看不到、改不了 dir，只留 show 里的几个子目录；files 是另外要藏的文件，/ 结尾的是整个目录，现在还没有也先占上。
 * 试过藏不住就返回空。它挡的是随手读到、顺手改掉；存心绕的程序可以请别的服务代跑，这里挡不住。
 */
export async function veil(dir: string, show: string[], files: string[]): Promise<string[] | undefined> {
  mkdirSync(dir, { recursive: true });
  for (const name of show) mkdirSync(join(dir, name), { recursive: true });
  const own = realpathSync(dir), open = show.map(name => join(own, name)), more = files.filter(file => !file.endsWith("/") && existsSync(file)).map(file => realpathSync(file));
  const whole = files.filter(file => file.endsWith("/")).map(file => { mkdirSync(file, { recursive: true, mode: 0o700 }); return realpathSync(file); });
  let words: string[];
  if (process.platform === "darwin") {
    const list = (kind: string, paths: string[]) => paths.map(path => `(${kind} ${JSON.stringify(path)})`).join(" ");
    words = ["/usr/bin/sandbox-exec", "-p", ["(version 1)(allow default)", `(deny file-read* file-write* ${list("subpath", [own, ...whole])} ${list("literal", more)})`, `(allow file-read-metadata ${list("literal", [own])})`, `(allow file-read* file-write* ${list("subpath", open)})`,
      // ps 是带特权的程序，不单独放行就跑不起来。
      '(allow process-exec* (literal "/bin/ps") (with no-sandbox))'].join("")];
  } else {
    // 凭据目录用不可进入的空挂载遮住，否则 bwrap 仍允许把空目录当工作目录。
    const ssh = "/etc/ssh/ssh_config.d", copy = join(own, "ssh.d");
    words = ["bwrap", "--dev-bind", "/", "/", "--tmpfs", own, ...open.flatMap(path => ["--bind", path, path]), ...more.flatMap(path => ["--ro-bind", "/dev/null", path]), ...whole.flatMap(path => ["--perms", "0000", "--tmpfs", path])];
    // 里面看系统文件都不是 root 的，ssh 会嫌它的配置不安全。换成自己名下的一份。
    if (existsSync(ssh)) {
      rmSync(copy, { recursive: true, force: true }); mkdirSync(copy);
      for (const name of readdirSync(ssh)) try { copyFileSync(join(ssh, name), join(copy, name)); } catch { /* 读不了的，ssh 自己也读不了 */ }
      words.push("--ro-bind", copy, ssh);
    }
    words.push("--");
  }
  const probe = join(own, ".藏住了吗");
  writeFileSync(probe, "露出来了");
  try {
    const { status, stdout } = spawnSync(words[0], [...words.slice(1), "bash", "-c", 'cat "$1" 2>/dev/null; cd "$2" && echo 好了', "_", probe, open[0] ?? "/"], { encoding: "utf8", timeout: 10_000 });
    return status === 0 && stdout.trim() === "好了" ? words : undefined;
  } finally { rmSync(probe, { force: true }); }
}

/** 开着的进程里，带着这个记号的。Mac 不给看系统自带程序的环境变量，再按进程组找；组长退了又冒出一个同号的，那是别人的组。 */
function marked(mark: string, group = 0, over = false): number[] {
  if (process.platform === "linux") return readdirSync("/proc").filter(name => /^\d+$/.test(name)).flatMap(name => {
    try { return readFileSync(`/proc/${name}/environ`, "latin1").includes(mark) && !/^State:\s+Z/m.test(readFileSync(`/proc/${name}/status`, "latin1")) ? [Number(name)] : []; } catch { return []; }
  });
  const rows = spawnSync("ps", ["-AEww", "-o", "pid=,pgid=,stat=,command="], { encoding: "utf8", maxBuffer: 50_000_000 }).stdout.split("\n").map(line => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)).filter(row => !!row)
    .map(([, pid, pgid, stat, words]) => ({ pid: Number(pid), pgid: Number(pgid), stat, words })).filter(row => !row.stat.startsWith("Z") && row.pid !== process.pid);
  const ours = group > 0 && !(over && rows.some(row => row.pid === group));
  return rows.filter(row => row.words.includes(mark) || ours && row.pgid === group).map(row => row.pid);
}

function part(file: string, from: number, length: number): string {
  const fd = openSync(file, "r"), buffer = Buffer.alloc(length);
  try { return buffer.subarray(0, readSync(fd, buffer, 0, length, from)).toString("utf8").replace(/^\uFFFD+|\uFFFD+$/g, ""); } finally { closeSync(fd); }
}
function ends(file: string): string {
  const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  if (!size) return "";
  return size <= KEEP * 2 ? part(file, 0, size) : `${part(file, 0, KEEP)}\n……中间太长，略去。全文在 ${file} ……\n${part(file, size - KEEP, KEEP)}`;
}

/** 跑一条命令，单独一个进程组，没有键盘。输出直接写进 logs 里的文件：留在后台的服务可以接着写，不会因为没人收就断掉。 */
export function openCommand({ command, cwd, env, logs, cover = [] }: { command: string; cwd: string; env: Env; logs: string; /** veil 给的，放在命令前面。 */ cover?: string[] }): Running {
  const id = crypto.randomUUID(), mark = `${MARK}=${id}`, file = join(logs, `${id}.txt`);
  mkdirSync(logs, { recursive: true });
  const out = openSync(file, "a", 0o600);
  // macOS 先切目录再套隔离，可能继承了 Gmail 等凭据目录。确认在隔离里也能进入，才运行命令。
  if (cover[0] === "/usr/bin/sandbox-exec") command = "pwd -P >/dev/null || exit 1\n" + command;
  // 不写明去哪，bwrap 找不到那个目录时会自己退回主目录接着跑。
  const [program, ...words] = [...(cover[0] === "bwrap" ? ["bwrap", "--chdir", cwd, ...cover.slice(1)] : cover), "bash", "-c", command];
  const child = spawn(program, words, { cwd, detached: true, stdio: ["ignore", out, out], env: { ...clean(env), TERM: "dumb", PAGER: "cat", GIT_PAGER: "cat", GIT_TERMINAL_PROMPT: "0", NO_COLOR: "1", [MARK]: id } });
  closeSync(out);
  let stopped = false, over = false, kept: string | undefined;
  const left = () => marked(mark, child.pid, over);
  const done = new Promise<{ code: number | null; stopped: boolean }>(yes => {
    const end = (code: number | null, problem = "") => {
      if (over) return;
      over = true;
      kept = ends(file) + problem;
      // 都给它看过了、也没有服务还在写的，文件就不留。
      if (statSync(file).size <= KEEP * 2 && !left().length) rmSync(file, { force: true });
      yes({ code, stopped });
    };
    child.on("error", error => end(null, error.message));
    child.on("exit", code => end(code));
  });
  const kill = (signal: NodeJS.Signals) => {
    if (!over) try { process.kill(-child.pid!, signal); } catch { /* 已经退了 */ }
    for (const pid of left()) try { process.kill(pid, signal); } catch { /* 已经退了 */ }
  };
  return { done, output: () => kept ?? ends(file), async stop() {
    stopped = true;
    if (!child.pid) return 0;
    kill("SIGTERM");
    for (let i = 0; i < 40 && left().length; i++) {
      if (i === 15) kill("SIGKILL");
      await Bun.sleep(50);
    }
    await Promise.race([done, Bun.sleep(500)]);
    return left().length;
  } };
}
