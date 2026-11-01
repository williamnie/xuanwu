import type { RunnerDatabase } from "../../db/database.ts";
import {
  deletePiMemoryItem,
  getPiMemoryItem,
  updatePiMemoryItem
} from "../../db/repositories/pi.ts";
import { cleanString } from "../../util/values.ts";

export type PiMemoryBatchAction = "disable" | "enable" | "forget" | "pin";
type PiMemoryBatchInput = { action: PiMemoryBatchAction; ids: string[] };

export function applyPiMemoryBatchAction(db: RunnerDatabase, input: PiMemoryBatchInput) {
  const ids = uniqueIDs(input.ids);
  const action = input.action;
  if (action === "forget") return forgetBatch(db, ids);
  const updated = ids.flatMap((id) => updateBatchItem(db, id, action));
  return { action, skipped: ids.filter((id) => !updated.includes(id)), updated };
}

function updateBatchItem(db: RunnerDatabase, id: string, action: Exclude<PiMemoryBatchAction, "forget">): string[] {
  try {
    if (!getPiMemoryItem(db, id)) return [];
    if (action === "pin") updatePiMemoryItem(db, id, { pinned: 1 });
    else updatePiMemoryItem(db, id, { disabled: action === "disable" ? 1 : 0 });
    return [id];
  } catch {
    return [];
  }
}

function forgetBatch(db: RunnerDatabase, ids: string[]) {
  // 受管记忆等被仓库层拒绝的条目计入 skipped，不中断整批。
  const forgotten = ids.filter((id) => {
    try { return deletePiMemoryItem(db, id); } catch { return false; }
  });
  return { action: "forget" as const, forgotten, skipped: ids.filter((id) => !forgotten.includes(id)) };
}

function uniqueIDs(ids: string[]): string[] {
  return [...new Set(ids.map(cleanString).filter(Boolean))];
}
