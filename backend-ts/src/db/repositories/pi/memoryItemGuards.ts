/**
 * 记忆写入的校验（从 memoryItems.ts 拆出）：推断记忆不能冒充用户确认、托管写入的形状。
 */
import type { RunnerDatabase } from "../../database.ts";
import {
  assertAutomaticMemoryCorrection,
  assertMemoryRevision,
  clearMemorySuppression,
  memorySuppression,
  memoryWriteIdentity,
  PiMemoryWriteError,
  recordMemoryHistory,
  recordMemoryReceipt,
  suppressMemory,
  type PiMemoryWriteOptions
} from "./memoryHistory.ts";
import { buildFilter, deleteByID, getByID, hasPatchValue, integerInput, listRows, now, requireCreateFields, updateByID, type PatchInput } from "./common.ts";
import {
  PI_MEMORY_TYPES,
  PI_MEMORY_LAYERS,
  PI_MEMORY_AUTHORITIES,
  normalizeCreate,
  normalizeUpdate,
  mapPiMemoryItem
} from "./memoryItemsModel.ts";
import { AGENT_IMPORT_KIND, AGENT_IMPORT_SOURCE, INBOX_TRIAGE_SOURCE, isInboxInferredKind, MANAGED_MEMORY_OWNERS } from "../../../pi/memory/memoryPolicy.ts";
import type { PiMemoryItem, PiMemoryItemInput } from "./memoryItems.ts";
import { confirmInferredMemory, getPiMemoryItem } from "./memoryItems.ts";
import { cleanString } from "../../../util/values.ts";

// TD-4 3.2 + #1076：Inbox 与 agent 导入各自限制来源和分类，不互相放宽。
export function assertInferredMemoryWrite(record: Pick<PiMemoryItem, "authority" | "source_type" | "kind">): void {
  if (record.source_type === AGENT_IMPORT_SOURCE && record.authority !== "source_inferred") {
    throw new PiMemoryWriteError("agent import authority changes only through explicit user confirmation");
  }
  if (record.authority !== "source_inferred") return;
  if (record.source_type === AGENT_IMPORT_SOURCE) {
    if (record.kind !== AGENT_IMPORT_KIND) throw new PiMemoryWriteError("agent import requires agent_memory kind");
    return;
  }
  // #1093：每晚对账复用事实/经历分类，不允许写入规则或用户偏好权威。
  if (record.source_type === "memory_consolidate" && ["person_fact", "project_fact", "episode"].includes(record.kind)) return;
  if (record.source_type !== INBOX_TRIAGE_SOURCE) throw new PiMemoryWriteError("source_inferred memory may only be written by inbox_triage");
  if (!isInboxInferredKind(record.kind)) throw new PiMemoryWriteError("source_inferred memory kind must be person_fact, project_fact, commitment or episode");
}

// TD-4 3.2 第 3、4 条：推断不能覆盖其他权威；已有推断的 authority 不能被任何自动流程改写，
// 升级为 user_explicit 只走用户确认接口 confirmInferredMemory。
export function assertInferredAuthorityStable(current: PiMemoryItem, input: PiMemoryItemInput): void {
  const incoming = cleanString(input.authority);
  if (incoming === "source_inferred" && current.authority !== "source_inferred") {
    throw new PiMemoryWriteError(`inferred memory cannot overwrite ${current.authority} memory`);
  }
  if (current.authority === "source_inferred" && incoming !== "" && incoming !== "source_inferred") {
    throw new PiMemoryWriteError("source_inferred authority changes only through explicit user confirmation");
  }
  if (incoming === "source_inferred") assertInferredMemoryWrite({ ...current, ...normalizeUpdate(input) } as PiMemoryItem);
}

// TD-4 第 9 节：受管记忆只能由其所有者（规则同步）改动；Pi 工具、反思、整理、导入、普通接口一律拒绝。
export function assertManagedMemoryWrite(current: PiMemoryItem, input: PiMemoryItemInput, options: Pick<PiMemoryWriteOptions, "managedBy">): void {
  const owner = cleanString(options.managedBy);
  if (current.managed_by !== "" && owner !== current.managed_by) {
    throw new PiMemoryWriteError(`memory is managed by ${current.managed_by}; change the rule instead of the memory`);
  }
  if (hasPatchValue(input, "managed_by") && cleanString(input.managed_by) !== current.managed_by) {
    throw new PiMemoryWriteError("managed_by is stable; only the rule owner creates managed memory");
  }
  if (current.managed_by !== "") assertManagedMemoryShape({ ...current, ...normalizeUpdate(input) } as PiMemoryItem, options);
}

export function assertManagedMemoryShape(
  record: Pick<PiMemoryItem, "managed_by" | "authority" | "kind" | "scope" | "source_type" | "source_id">,
  options: Pick<PiMemoryWriteOptions, "managedBy">
): void {
  if (record.managed_by === "") return;
  if (!(MANAGED_MEMORY_OWNERS as readonly string[]).includes(record.managed_by)) {
    throw new PiMemoryWriteError(`managed_by must be one of ${MANAGED_MEMORY_OWNERS.join(", ")}`);
  }
  if (cleanString(options.managedBy) !== record.managed_by) {
    throw new PiMemoryWriteError(`only ${record.managed_by} can write managed memory`);
  }
  if (record.authority !== "user_explicit" || record.kind !== "workflow" || record.scope !== "global" ||
    record.source_type !== record.managed_by || record.source_id === "") {
    throw new PiMemoryWriteError("managed memory must be global user_explicit workflow sourced from its rule");
  }
}

export function mustGetPiMemoryItem(db: RunnerDatabase, id: string): PiMemoryItem {
  const record = getPiMemoryItem(db, id);
  if (!record) throw new Error("PI memory item missing after write");
  return record;
}
