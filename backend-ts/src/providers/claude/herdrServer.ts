import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { bt } from "../../i18n/text.ts";

/** 玄武专用的 herdr 会话：与用户自己的默认会话隔离，用户可 `herdr session attach xuanwu` 接手。 */
export const XUANWU_HERDR_SESSION = "xuanwu";
const START_WAIT_MS = 10_000;
const RETRY_INTERVAL_MS = 30_000;
const lastAttempt = new Map<string, number>();

export type HerdrServerStart = { started: boolean; reason?: string };

/**
 * 确保 herdr 无界面服务在运行：socket 可用即返回；否则在后台拉起 `herdr --session <s> server`。
 * 服务进程脱离玄武的进程组（systemd 下另起 transient unit），玄武或节点重启不会带走 Claude 终端。
 * 同一 socket 30 秒内只尝试一次，避免状态轮询反复拉起失败的服务。
 */
export function ensureHerdrServer(herdr: string, socket: string, session: string, env: Record<string, string | undefined>, ping: () => boolean): HerdrServerStart {
  if (isSocket(socket) && ping()) return { started: false };
  const now = Date.now();
  if (now - (lastAttempt.get(socket) ?? 0) < RETRY_INTERVAL_MS) return { started: false, reason: bt("b.providers.claude.herdrServer.1") };
  lastAttempt.set(socket, now);
  try {
    launchDetached(herdr, session, env);
  } catch (error) {
    return { started: false, reason: bt("b.providers.claude.herdrServer.2", { value: error instanceof Error ? error.message : String(error) }) };
  }
  const deadline = Date.now() + START_WAIT_MS;
  while (Date.now() < deadline) {
    if (isSocket(socket) && ping()) { lastAttempt.delete(socket); return { started: true }; }
    Bun.sleepSync(200);
  }
  return { started: false, reason: bt("b.providers.claude.herdrServer.3") };
}

function launchDetached(herdr: string, session: string, env: Record<string, string | undefined>): void {
  const cleanEnv = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  // systemd 服务在停止时会杀掉整个 cgroup；放进独立的 transient unit 才能跨玄武重启存活。
  const systemdRun = process.platform === "linux" && env.INVOCATION_ID ? Bun.which("systemd-run") : null;
  const argv = systemdRun
    ? [systemdRun, "--user", "--collect", "--quiet", `--unit=xuanwu-herdr-${session}-${process.pid}`, herdr, "--session", session, "server"]
    : [herdr, "--session", session, "server"];
  const child = spawn(argv[0]!, argv.slice(1), { detached: true, stdio: "ignore", env: cleanEnv });
  child.on("error", () => {});
  child.unref();
}

function isSocket(path: string): boolean {
  try { return existsSync(path) && statSync(path).isSocket(); } catch { return false; }
}
