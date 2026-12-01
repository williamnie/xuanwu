import type { RunnerDatabase } from "../../db/database.ts";
import { listRemoteNodes } from "../../db/repositories/nodes.ts";
import type { NodeHub } from "../../nodes/hub.ts";
import { scanNodeMemories } from "../../nodes/remoteMemories.ts";
import { listMemoryImportCandidates, memoryImportCounts } from "./memoryImport.ts";
import { MEMORY_IMPORT_ORIGINS, readMemoryImportSources, type MemoryImportSourceOptions } from "./memoryImportSources.ts";
import { storeMemoryImportScan, type MachineMemorySources } from "./memoryImportScanStore.ts";
import { bt } from "../../i18n/text.ts";

type MachineResult = { machine: string; machine_name: string; count: number; errors: string[]; truncated: boolean };
type ScanContext = { database: RunnerDatabase; nodeHub?: NodeHub; localSkillHomeDir?: string; onlineOnly?: boolean };
const pending = new WeakMap<RunnerDatabase, Promise<unknown>>();

/** 同一个数据库的扫描串行合并，防止较早的慢请求删除新扫描的数据。 */
export function scanMemoryImportMachines(context: ScanContext) {
  const previous = pending.get(context.database) ?? Promise.resolve();
  const result = previous.catch(() => {}).then(() => scan(context));
  pending.set(context.database, result);
  void result.finally(() => {
    if (pending.get(context.database) === result) pending.delete(context.database);
  }).catch(() => {});
  return result;
}

async function scan({ database: db, nodeHub, localSkillHomeDir, onlineOnly }: ScanContext) {
  const batches: MachineMemorySources[] = [];
  const local: MachineResult = { machine: "local", machine_name: bt("b.pi.memory.memoryImportMachines.1"), count: 0, errors: [], truncated: false };
  let sources: ReturnType<typeof readMemoryImportSources> = [];
  try {
    const options: MemoryImportSourceOptions = { home: localSkillHomeDir };
    sources = readMemoryImportSources(options);
    local.count = sources.reduce((count, source) => count + source.items.length, 0);
    local.errors = sources.flatMap(source => source.errors);
    batches.push({ machine: "local", sources, complete: local.errors.length === 0 });
  } catch (error) {
    local.errors.push(error instanceof Error ? error.message : String(error));
  }
  const remote = await Promise.all(listRemoteNodes(db).filter(node => !onlineOnly || nodeHub?.isOnline(node.id)).map(async node => {
    const machine: MachineResult = { machine: node.id, machine_name: node.name, count: 0, errors: [], truncated: false };
    if (!nodeHub?.isOnline(node.id)) {
      machine.errors.push(bt("b.pi.memory.memoryImportMachines.2"));
      return machine;
    }
    try {
      const result = await scanNodeMemories(nodeHub, node.id);
      machine.count = result.candidates.length;
      machine.truncated = result.truncated;
      batches.push({ machine: node.id, complete: !result.truncated, sources: MEMORY_IMPORT_ORIGINS.map(origin => ({
        origin, root: "", exists: true, errors: [], items: result.candidates.filter(item => item.origin === origin)
      })) });
    } catch (error) {
      machine.errors.push(error instanceof Error ? error.message : String(error));
    }
    return machine;
  }));
  storeMemoryImportScan(db, batches);
  return {
    sources: sources.map(({ items, ...source }) => ({ ...source, items: items.length })),
    machines: [local, ...remote],
    candidates: listMemoryImportCandidates(db, { status: "new" }), counts: memoryImportCounts(db)
  };
}
