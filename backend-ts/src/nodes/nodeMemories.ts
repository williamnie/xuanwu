import { memoryImportContentHash, memoryImportSecretReason } from "../pi/memory/memoryImportSafety.ts";
import { readMemoryImportSources, type MemoryImportOrigin, type MemoryImportSourceOptions, type RawMemoryCandidate } from "../pi/memory/memoryImportSources.ts";
import type { NodeCommandHandler } from "./agent.ts";
import { bt } from "../i18n/text.ts";

export const MEMORY_SCAN_VERSION = 1;
export const MEMORY_SCAN_LIMIT = 2000;
export const MEMORY_SCAN_UPGRADE = () => (bt("b.nodes.nodeMemories.1"));
export type NodeMemoryCandidate = RawMemoryCandidate & { origin: MemoryImportOrigin; content_hash: string };
export type NodeMemoryScanResult = { version: number; candidates: NodeMemoryCandidate[]; truncated: boolean };

/** 目录只由节点本机配置决定，不接受 RPC 中的路径。只读，不写候选表。 */
export function nodeMemoryScanHandler(options: MemoryImportSourceOptions = {}): NodeCommandHandler {
  return async params => {
    if (!params || (params as { version?: unknown }).version !== MEMORY_SCAN_VERSION) throw new Error(MEMORY_SCAN_UPGRADE());
    const candidates: NodeMemoryCandidate[] = [];
    for (const source of readMemoryImportSources(options)) {
      for (const item of source.items) {
        if (memoryImportSecretReason(item.content)) continue;
        if (candidates.length === MEMORY_SCAN_LIMIT) return { version: MEMORY_SCAN_VERSION, candidates, truncated: true };
        candidates.push({ ...item, origin: source.origin, content_hash: memoryImportContentHash(item.content) });
      }
    }
    return { version: MEMORY_SCAN_VERSION, candidates, truncated: false };
  };
}
