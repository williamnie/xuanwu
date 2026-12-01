import type { NodeHub } from "./hub.ts";
import { MEMORY_SCAN_LIMIT, MEMORY_SCAN_UPGRADE, MEMORY_SCAN_VERSION, type NodeMemoryCandidate, type NodeMemoryScanResult } from "./nodeMemories.ts";
import { isMemoryImportKind, MEMORY_IMPORT_ORIGINS } from "../pi/memory/memoryImportSources.ts";
import { bt } from "../i18n/text.ts";

/** 中心只取回候选；调用方负责后续人工筛选和导入。 */
export async function scanNodeMemories(hub: NodeHub, nodeId: string): Promise<NodeMemoryScanResult> {
  let result: unknown;
  try {
    result = await hub.request(nodeId, "memory.scan", { version: MEMORY_SCAN_VERSION }, 60_000);
  } catch (error) {
    if (error instanceof Error && error.message.includes("unknown method")) throw new Error(MEMORY_SCAN_UPGRADE());
    throw error;
  }
  const value = result as Partial<NodeMemoryScanResult> | null;
  if (!value || value.version !== MEMORY_SCAN_VERSION) throw new Error(MEMORY_SCAN_UPGRADE());
  if (!Array.isArray(value.candidates) || value.candidates.length > MEMORY_SCAN_LIMIT ||
      !value.candidates.every(isCandidate) || typeof value.truncated !== "boolean") throw new Error(bt("b.nodes.remoteMemories.1"));
  return value as NodeMemoryScanResult;
}

function isCandidate(value: unknown): value is NodeMemoryCandidate {
  if (!value || typeof value !== "object") return false;
  const item = value as NodeMemoryCandidate;
  return MEMORY_IMPORT_ORIGINS.includes(item.origin) && typeof item.kind === "string" && isMemoryImportKind(item.kind) &&
    [item.file, item.section, item.project, item.content].every(field => typeof field === "string") &&
    typeof item.content_hash === "string" && /^[a-f0-9]{64}$/.test(item.content_hash);
}
