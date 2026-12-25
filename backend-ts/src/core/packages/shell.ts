import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { Type } from "typebox";
import type { Package } from "../package.ts";

export interface ShellLimits { seconds?: number; memoryMb?: number }
/** 主 agent 要等它跑完，所以时间给得短。 */
const SECONDS = 60;
const MEMORY_MB = 2048;
const TASKS = 256;
const MAX_FILE_KB = 512 * 1024;
/** 输出太长时，头尾各留这么多字。 */
const KEEP = 4_000;

/**
 * 只列出给它看的，没列的它都看不到：系统程序只读，自己的目录可写，别的什么都没有。目录里外同一个路径，它报的地址主人打得开。
 * env -i 要放在 bwrap 前面：不然里面能从 /proc/1/environ 读到我们自己的环境变量。
 */
const box = (work: string, memoryMb: number, command: string) => [
  "--user", "--scope", "--quiet", "--collect", "-p", `MemoryMax=${memoryMb}M`, "-p", "MemorySwapMax=0", "-p", `TasksMax=${TASKS}`,
  "/usr/bin/env", "-i", "/usr/bin/bwrap",
  "--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent", "--new-session", "--cap-drop", "ALL",
  "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
  "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--bind", work, work, "--chdir", work,
  "--setenv", "HOME", work, "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "LANG", "C.UTF-8",
  "/usr/bin/bash", "-c", `ulimit -f ${MAX_FILE_KB}; exec 2>&1; exec /usr/bin/bash -c "$1"`, "_", command,
];

async function runBoxed(work: string, command: string, signal: AbortSignal | undefined, limits: ShellLimits): Promise<{ code: number | null; output: string; why?: "停了" | "时间到了" }> {
  const { XDG_RUNTIME_DIR = "", DBUS_SESSION_BUS_ADDRESS = "" } = process.env;
  return await new Promise((yes, no) => {
    if (signal?.aborted) { yes({ code: null, output: "", why: "停了" }); return; }
    const child = spawn("/usr/bin/systemd-run", box(work, limits.memoryMb ?? MEMORY_MB, command), { stdio: ["ignore", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin", XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS } });
    let head = "", tail = "", cut = false;
    let why: "停了" | "时间到了" | undefined;
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text: string) => {
      const room = KEEP - head.length;
      if (room > 0) { head += text.slice(0, room); text = text.slice(room); }
      if (tail.length + text.length > KEEP) cut = true;
      tail = (tail + text).slice(-KEEP);
    });
    // 外层一死，里面的 1 号进程跟着死，整个隔离环境的进程都没了。
    const kill = (reason: typeof why) => { why ??= reason; child.kill("SIGKILL"); };
    const stop = () => kill("停了");
    const timer = setTimeout(() => kill("时间到了"), (limits.seconds ?? SECONDS) * 1000);
    signal?.addEventListener("abort", stop, { once: true });
    const clean = () => { clearTimeout(timer); signal?.removeEventListener("abort", stop); };
    child.on("error", error => { clean(); no(error); });
    child.on("close", code => { clean(); yes({ code, output: `${head}${cut ? "\n……中间太长，略去……\n" : ""}${tail}`.trim(), why }); });
  });
}

/** 用真要用的那套参数试跑一次。跑不起来就是关不住。 */
export async function canIsolate(work = tmpdir()): Promise<boolean> {
  if (process.platform !== "linux") return false;
  try {
    const { code, output } = await runBoxed(work, `test ! -e /etc && test ! -e '${import.meta.path}' && test ! -w /usr && echo 关住了`, undefined, { seconds: 10 });
    return code === 0 && output === "关住了";
  } catch { return false; }
}

/** 给主 agent 一个跑命令的地方。里面没有主人的文件和密钥，不能联网，所以不用过关口。 */
export async function shellPackage(options: { work: string; limits?: ShellLimits; isolate?: () => Promise<boolean> }): Promise<Package> {
  const { work, limits = {} } = options;
  mkdirSync(work, { recursive: true });
  if (!await (options.isolate ?? (() => canIsolate(work)))()) return { id: "shell", actions: [] };
  const seconds = limits.seconds ?? SECONDS;
  return { id: "shell", actions: [{
    name: "run_command", level: "look",
    description: `在隔离环境里跑一条 bash 命令：算东西、处理文字、写脚本、整理文件。有 python3、node、git、jq。它不能联网，看不到主人的文件，只有自己的目录 ${work}，里面的文件下次还在，主人在他电脑上也从这里打开。最多跑 ${seconds} 秒。`,
    params: Type.Object({ command: Type.String({ description: "bash 命令，可以多行", maxLength: 60_000 }) }),
    preview: ({ command }) => `跑命令：${command}`,
    trace: ({ command }) => `跑了命令：${command.length > 200 ? `${command.slice(0, 200)}……` : command}`,
    run: async ({ command }, _id, signal, log) => {
      log?.("command", "start", { command });
      const { code, output, why } = await runBoxed(work, command, signal, limits);
      log?.("command", "end", { code, ...(why ? { why } : {}), output: output.slice(0, 500) });
      const end = why === "时间到了" ? `跑了 ${seconds} 秒，时间到了，已经停掉` : why ? "被叫停了，没跑完" : code === 0 ? "跑完了" : `没成，退出码 ${code ?? "没有，被系统杀掉"}`;
      return { ok: !why && code === 0, text: `${output || "（没有输出）"}\n\n【${end}】` };
    },
  }] };
}
