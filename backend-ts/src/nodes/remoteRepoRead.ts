import { NodeOfflineError } from "./hub.ts";
import { projectLocation } from "./projectLocation.ts";
import type { NodeRepoReadMethod } from "./nodeRepoRead.ts";

type RemoteRepoReader = (nodeId: string, input: { input: Record<string, unknown>; method: NodeRepoReadMethod; path: string }) => Promise<unknown>;

/** 中心 PI 读取远程项目仓库的唯一入口；Core 启动时由节点运行时安装。 */
let reader: RemoteRepoReader | undefined;

export function installRemoteRepoReader(next: RemoteRepoReader): () => void {
  reader = next;
  return () => {
    if (reader === next) reader = undefined;
  };
}

/** 失败时抛出带原因的错误：PI 需要区分「节点不可达」与「代码里没有」，不能把环境问题当证据缺失。 */
export async function readRemoteRepo(cwd: string, method: NodeRepoReadMethod, input: object): Promise<unknown> {
  const { nodeId, path } = projectLocation(cwd);
  if (nodeId === "") throw new Error("project is not on a remote node");
  if (!reader) throw new Error(`remote repository unavailable: node runtime is not installed on this hub (node ${nodeId})`);
  try {
    return await reader(nodeId, { input: { ...input }, method, path });
  } catch (error) {
    if (error instanceof NodeOfflineError) throw new Error(`remote repository unavailable: node ${nodeId} is offline`);
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("unknown method: repo.read")) {
      throw new Error(`remote repository unavailable: node ${nodeId} runs an outdated xuanwu build without repo.read; upgrade the node`);
    }
    throw error;
  }
}
