/**
 * macOS 通知走玄武自己的小程序（native/macos-notifier，编好的放在仓库里，打包时复制到可执行文件旁），不借用脚本编辑器等别的应用：
 * 借用时权限在别人名下，没授权的话命令照样报成功，通知却被系统丢掉。
 *
 * 内容写进只有本用户能读的临时目录，不放命令行参数；程序把结果写回同一目录。
 */
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRecord } from "../util/values.ts";

export type MacNotifierRequest = { command: "status" } | { command: "notify"; title: string; body: string; url: string };
/** ok 能弹 / 已弹；asking 系统正在问用户；undetermined 还没问过；denied 没开通知或横幅。 */
export type MacNotifierState = "ok" | "asking" | "undetermined" | "denied";
type Run = (command: string[]) => Promise<{ code: number; stderr: string }>;

export class MacNotifierLaunchError extends Error {}

const STATES: readonly unknown[] = ["ok", "asking", "undetermined", "denied"] satisfies MacNotifierState[];
const POLL_MS = 100;

export function macNotifierApp(): string | null {
  const app = `${process.execPath}.notifier/Xuanwu.app`;
  return existsSync(app) ? app : null;
}

export async function callMacNotifier(app: string, request: MacNotifierRequest, run: Run, timeoutMs: number): Promise<MacNotifierState> {
  const directory = await mkdtemp(join(tmpdir(), "xuanwu-notice-"));
  try {
    await writeFile(join(directory, "request.json"), JSON.stringify(request), { mode: 0o600 });
    // 必须经 open 启动：直接执行里面的程序时，系统不一定把它认作这个应用。-g 不抢焦点，-n 不复用正在等授权的那个。
    const launched = await run(["/usr/bin/open", "-n", "-g", app, "--args", "--request", directory]);
    if (launched.code !== 0) throw new MacNotifierLaunchError(`could not start the notifier: ${launched.stderr.trim().slice(0, 200) || `exit ${launched.code}`}`);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const text = await readFile(join(directory, "result.json"), "utf8").catch(() => "");
      if (text) return parseResult(text);
      await Bun.sleep(POLL_MS);
    }
    throw new Error("the notifier did not answer");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function parseResult(text: string): MacNotifierState {
  const value: unknown = JSON.parse(text);
  const result = isRecord(value) ? value : {};
  if (STATES.includes(result.state)) return result.state as MacNotifierState;
  throw new Error(`notifier failed: ${String(result.detail ?? "").slice(0, 200) || "unknown error"}`);
}
