/**
 * Codex 给每个加载着的会话持有一把系统文件锁 `<CODEX_HOME>/thread-writer-locks/<id>.lock`（codex-rs/rollout/src/writer_lock.rs）。
 * 只要 App 或终端里的 codex 还开着这段会话，即便空闲也一直占着；别的进程 `thread/resume` 必然撞上 "already has an active writer"。
 * 这里只读地看是谁占着（lsof + ps），不去抢锁，好在发送之前就告诉用户，而不是发了再失败。
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type CodexWriterHolder = "app" | "terminal";
type Run = (cmd: string[]) => Promise<{ code: number; out: string }>;

const run: Run = async cmd => {
  try {
    const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
    const timer = setTimeout(() => proc.kill(), 3_000);
    const out = await new Response(proc.stdout).text();
    const code = await proc.exited;
    clearTimeout(timer);
    return { code, out };
  } catch { return { code: -1, out: "" }; }
};

const LSOF = ["/usr/sbin/lsof", "/usr/bin/lsof", "/bin/lsof"];

/** null：没人占着；undefined：这台机器看不出来（没有 lsof 等），沿用原来先试再说的做法。 */
export async function codexWriterHolder(sessionId: string, codexHome?: string, exec: Run = run, self = process.pid): Promise<CodexWriterHolder | null | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return undefined;
  const path = join(codexHome || process.env.CODEX_HOME || join(homedir(), ".codex"), "thread-writer-locks", `${sessionId}.lock`);
  if (!existsSync(path)) return null;
  const lsof = LSOF.find(item => existsSync(item));
  if (!lsof) return undefined;
  const listed = await exec([lsof, "-Fp", "--", path]);
  // lsof 没找到打开者时退出码为 1 且无输出。
  if (listed.code !== 0 && !listed.out.trim()) return listed.code === 1 ? null : undefined;
  const pids = [...new Set(listed.out.split("\n").filter(line => /^p\d+$/.test(line)).map(line => Number(line.slice(1))))].filter(pid => pid !== self);
  let holder: CodexWriterHolder | null = null;
  for (const pid of pids) {
    // 玄武自己起的 codex app-server 占着不算：续聊本来就走它。
    if (await descendsFrom(pid, self, exec)) continue;
    const command = (await exec(["ps", "-o", "command=", "-p", String(pid)])).out;
    if (!command.trim()) continue;
    if (/Codex\.app\/|ChatGPT\.app\/|codex-desktop/i.test(command)) return "app";
    holder = "terminal";
  }
  return holder;
}

async function descendsFrom(pid: number, ancestor: number, exec: Run) {
  let current = pid;
  for (let depth = 0; depth < 8 && current > 1; depth++) {
    const parent = Number((await exec(["ps", "-o", "ppid=", "-p", String(current)])).out.trim());
    if (!Number.isSafeInteger(parent) || parent <= 1) return false;
    if (parent === ancestor) return true;
    current = parent;
  }
  return false;
}

export function codexHeldReason(holder: CodexWriterHolder) {
  return holder === "app"
    ? "电脑上的 Codex App 正开着这段会话，但没接玄武转过去的话，玄武这次不发。可以在 App 里接着说（这里能复制要说的话），或在 App 里关掉这段会话后再回来发。"
    : "这段会话正在电脑终端里的 codex 开着，玄武不发，免得打断你。可以到那个终端里接着说（这里能复制要说的话），或退出那个 codex 后再回来发。";
}
