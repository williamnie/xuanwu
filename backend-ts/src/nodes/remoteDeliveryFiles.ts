import { NodeOfflineError } from "./hub.ts";
import type { DeliveryFile, NodeDeliveryFilesParams } from "./nodeDeliveryFiles.ts";
import { projectLocation } from "./projectLocation.ts";

type RemoteDeliveryFileReader = (nodeId: string, input: NodeDeliveryFilesParams) => Promise<DeliveryFile[]>;
let reader: RemoteDeliveryFileReader | undefined;

export function installRemoteDeliveryFileReader(next: RemoteDeliveryFileReader): () => void {
  reader = next;
  return () => { if (reader === next) reader = undefined; };
}

export async function readRemoteDeliveryFiles(cwd: string, paths: string[], baseline: string): Promise<DeliveryFile[]> {
  const { nodeId, path } = projectLocation(cwd);
  if (!nodeId || !reader) throw new Error("Remote delivery unavailable: node runtime is not installed");
  try {
    return await reader(nodeId, { path, paths, baseline });
  } catch (error) {
    if (error instanceof NodeOfflineError) throw new Error(`Remote delivery unavailable: node ${nodeId} is offline`);
    if (error instanceof Error && error.message.includes("unknown method: workspace.readFiles")) {
      throw new Error(`Remote delivery unavailable: upgrade node ${nodeId} to support workspace.readFiles`);
    }
    throw error;
  }
}
