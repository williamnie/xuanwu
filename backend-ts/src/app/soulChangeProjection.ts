import type { RunnerDatabase } from "../db/database.ts";
import type { PiAction } from "../db/repositories/pi.ts";
import { getPiSoulHistoryEntry } from "../db/repositories/pi/soul.ts";
import { DEFAULT_SOUL } from "../pi/soul/soul.ts";
import type { SoulChange } from "./soulChangeContract.ts";

/** Read-only display data, anchored to the revision approved by the original proposal. */
export function soulChangeFields(db: RunnerDatabase, action: Pick<PiAction, "action_type" | "payload_json">): { soul_change?: SoulChange } {
  if (action.action_type !== "soul.update") return {};
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(action.payload_json); } catch { return {}; }
  if (!payload || typeof payload.content !== "string") return {};
  const revision = payload.expected_revision;
  const before = revision === 0 ? DEFAULT_SOUL() : typeof revision === "number" && Number.isSafeInteger(revision) && revision > 0
    ? getPiSoulHistoryEntry(db, revision)?.content ?? null : null;
  return { soul_change: {
    reason: typeof payload.reason === "string" ? payload.reason : "",
    before, after: payload.content,
    lines: before === null ? [] : soulLineDiff(before, payload.content)
  } };
}

/** LCS preserves unchanged lines. Bound memory/work for documents with many tiny lines. */
export function soulLineDiff(before: string, after: string): SoulChange["lines"] {
  const a = before.split("\n"), b = after.split("\n");
  const lines: SoulChange["lines"] = [];
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) {
    lines.push({ kind: "context", text: a[start++]! });
  }
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const n = endA - start, m = endB - start;
  if (n * m > 1_000_000) {
    // Still an exact comparison; avoid quadratic allocation on pathological input.
    for (let i = start; i < endA; i++) lines.push({ kind: "removed", text: a[i]! });
    for (let j = start; j < endB; j++) lines.push({ kind: "added", text: b[j]! });
  } else {
    const width = m + 1;
    const lcs = new Uint16Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] = a[start + i] === b[start + j]
        ? 1 + lcs[(i + 1) * width + j + 1]!
        : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
    }
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        lines.push({ kind: "context", text: a[start + i++]! }); j++;
      } else if (i < n && (j === m || lcs[(i + 1) * width + j]! >= lcs[i * width + j + 1]!)) {
        lines.push({ kind: "removed", text: a[start + i++]! });
      } else lines.push({ kind: "added", text: b[start + j++]! });
    }
  }
  for (let i = endA; i < a.length; i++) lines.push({ kind: "context", text: a[i]! });
  return lines;
}
