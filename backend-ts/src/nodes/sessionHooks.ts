import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { inspectHooks, installHooks } from "../../../scripts/agent-hooks/settings.mjs";
import source from "../../../scripts/agent-hooks/session-hook.mjs" with { type: "text" };

export type HookInspection = ReturnType<typeof inspectHooks>;
export type HookExecutor = (method: "hooks.status" | "hooks.install", token?: string) => Promise<HookInspection>;

// 安装器与脚本编入二进制。在目标机器只运行自身携带的代码，中心不能下发脚本或安装目录。
export function executeSessionHooks(hub: string, method: "hooks.status" | "hooks.install", token?: string, home = homedir()): HookInspection {
  const node = Bun.which("node");
  if (!node) throw new Error("这台机器需要安装 Node.js 并加入玄武服务的 PATH");
  const options = { home, node: realpathSync(node), hub: new URL(hub).origin, source };
  if (method === "hooks.install") installHooks({ ...options, token });
  return inspectHooks(options);
}
