/**
 * 用户级程序目录 `~/.local/bin`：一键安装的工具（dws、lark-cli、herdr）都装在这里。
 * 后台服务的 PATH 是安装玄武那一刻记下的，可能不含它；启动时补到最后，不改变已有程序的优先级。
 */
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export function userLocalDir(env: Record<string, string | undefined> = process.env): string {
  return join(env.HOME || homedir(), ".local");
}

/** `Bun.which` 默认用进程启动时的 PATH，看不到上面补进去的目录；查一键安装的工具要走这里。 */
export function whichOnPath(bin: string, env: Record<string, string | undefined> = process.env): string | null {
  return Bun.which(bin, { PATH: env.PATH ?? "" });
}

/** 启动时把 `~/.local/bin` 补到 PATH 最后。 */
export function ensureUserBinOnPath(env: Record<string, string | undefined> = process.env): void {
  const bin = join(userLocalDir(env), "bin");
  const entries = (env.PATH ?? "").split(delimiter).filter(Boolean);
  if (!entries.includes(bin)) env.PATH = [...entries, bin].join(delimiter);
}
