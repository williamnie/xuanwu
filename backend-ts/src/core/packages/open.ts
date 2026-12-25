import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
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

const clean = (env: Env): Env => Object.fromEntries(Object.entries(env).filter(([key]) => !/^(XUANWU_|XW_)/.test(key) && !["_", "PWD", "OLDPWD", "SHLVL"].includes(key)));

/** 开着的进程里，带着这个记号的。 */
function marked(mark: string): number[] {
  if (process.platform === "linux") return readdirSync("/proc").filter(name => /^\d+$/.test(name)).flatMap(name => {
    try { return readFileSync(`/proc/${name}/environ`, "latin1").includes(mark) && !/^State:\s+Z/m.test(readFileSync(`/proc/${name}/status`, "latin1")) ? [Number(name)] : []; } catch { return []; }
  });
  return spawnSync("ps", ["-AEww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 50_000_000 }).stdout.split("\n").filter(line => line.includes(mark)).map(line => Number.parseInt(line, 10)).filter(pid => pid > 0 && pid !== process.pid);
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
export function openCommand({ command, cwd, env, logs }: { command: string; cwd: string; env: Env; logs: string }): Running {
  const id = crypto.randomUUID(), mark = `${MARK}=${id}`, file = join(logs, `${id}.txt`);
  mkdirSync(logs, { recursive: true });
  const out = openSync(file, "a", 0o600);
  const child = spawn("bash", ["-c", command], { cwd, detached: true, stdio: ["ignore", out, out], env: { ...clean(env), TERM: "dumb", PAGER: "cat", GIT_PAGER: "cat", GIT_TERMINAL_PROMPT: "0", NO_COLOR: "1", [MARK]: id } });
  closeSync(out);
  let stopped = false, over = false, kept: string | undefined;
  const done = new Promise<{ code: number | null; stopped: boolean }>(yes => {
    const end = (code: number | null, problem = "") => {
      if (over) return;
      over = true;
      kept = ends(file) + problem;
      // 都给它看过了、也没有服务还在写的，文件就不留。
      if (statSync(file).size <= KEEP * 2 && !marked(mark).length) rmSync(file, { force: true });
      yes({ code, stopped });
    };
    child.on("error", error => end(null, error.message));
    child.on("exit", code => end(code));
  });
  const kill = (signal: NodeJS.Signals) => {
    if (!over) try { process.kill(-child.pid!, signal); } catch { /* 已经退了 */ }
    for (const pid of marked(mark)) try { process.kill(pid, signal); } catch { /* 已经退了 */ }
  };
  return { done, output: () => kept ?? ends(file), async stop() {
    stopped = true;
    if (!child.pid) return 0;
    kill("SIGTERM");
    for (let i = 0; i < 40 && marked(mark).length; i++) {
      if (i === 15) kill("SIGKILL");
      await Bun.sleep(50);
    }
    await Promise.race([done, Bun.sleep(500)]);
    return marked(mark).length;
  } };
}
