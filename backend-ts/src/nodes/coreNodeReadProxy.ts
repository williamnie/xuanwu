import { NodeOfflineError } from "./hub.ts";
import type { NodeGitRunResult } from "./nodeGit.ts";
import { installRemoteGitRunner } from "./remoteGit.ts";
import { installRemoteRepoReader } from "./remoteRepoRead.ts";
import { installRemoteDeliveryFileReader } from "./remoteDeliveryFiles.ts";
import type { DeliveryFile } from "./nodeDeliveryFiles.ts";

/** Core 代 Agentic Worker 转发到节点的只读命令。 */
export const NODE_PROXY_READ_METHODS = ["repo.read", "git.run", "workspace.readFiles"] as const;

type ProxyOptions = { coreAddr: string; authToken: () => string | Promise<string>; fetch?: typeof fetch };

/**
 * 分进程部署时节点连接只在 Core；Agentic Worker 的 PI 验收读取远程项目仓库与 git 时，
 * 经 Core 的 /api/nodes/:id/read 转发，语义与 Core 内直连一致（离线抛 NodeOfflineError）。
 */
export function installCoreNodeReadProxy(options: ProxyOptions): () => void {
  const call = (nodeId: string, method: (typeof NODE_PROXY_READ_METHODS)[number], params: unknown, timeoutMs: number) =>
    proxyNodeRead(options, nodeId, method, params, timeoutMs);
  const uninstallRepo = installRemoteRepoReader(async (nodeId, input) => await call(nodeId, "repo.read", input, 15_000));
  const uninstallGit = installRemoteGitRunner(async (nodeId, input) => (
    await call(nodeId, "git.run", input, input.timeoutMs + 5_000) as NodeGitRunResult
  ));
  const uninstallDeliveryFiles = installRemoteDeliveryFileReader(async (nodeId, input) => (
    await call(nodeId, "workspace.readFiles", input, 30_000) as DeliveryFile[]
  ));
  return () => { uninstallRepo(); uninstallGit(); uninstallDeliveryFiles(); };
}

export async function proxyNodeRead(
  options: ProxyOptions,
  nodeId: string,
  method: string,
  params: unknown,
  timeoutMs: number
): Promise<unknown> {
  const base = /^https?:\/\//i.test(options.coreAddr) ? options.coreAddr.replace(/\/+$/, "") : `http://${options.coreAddr.replace(/\/+$/, "")}`;
  const token = await options.authToken();
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(`${base}/api/nodes/${encodeURIComponent(nodeId)}/read`, {
      body: JSON.stringify({ method, params, timeoutMs }),
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      method: "POST",
      signal: AbortSignal.timeout(timeoutMs + 5_000)
    });
  } catch (error) {
    throw new Error(`Core unreachable for node read: ${error instanceof Error ? error.message : String(error)}`);
  }
  const body = await response.json().catch(() => ({})) as { error?: string; offline?: boolean; result?: unknown };
  if (response.status === 503 || body.offline) throw new NodeOfflineError(`node ${nodeId} is offline`);
  if (!response.ok) throw new Error(body.error || `Core node read failed: HTTP ${response.status}`);
  return body.result;
}
