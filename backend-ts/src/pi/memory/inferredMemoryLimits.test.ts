import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { rememberInferredMemory } from "./inferredMemory.ts";

test("同一来源当天超过 50 条推断记忆仍可写入，每段保留 5 条上限", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "inferred-memory-limits-"));
  const db = await openDatabase({ stateDir });
  try {
    for (let segment = 0; segment < 11; segment++) {
      const result = rememberInferredMemory(db, { source: "synthetic", inboxChatID: segment + 1, senders: [] },
        Array.from({ length: 5 }, (_, index) => ({ text: `段 ${segment} 的测试事件 ${index}`, kind: "episode" })));
      expect(result.written).toHaveLength(5);
      expect(result.rejected).toEqual([]);
    }
    const result = rememberInferredMemory(db, { source: "synthetic", inboxChatID: 12, senders: [] },
      Array.from({ length: 7 }, (_, index) => ({ text: `最后一段的测试事件 ${index}`, kind: "episode" })));
    expect(result.written).toHaveLength(5);
    expect(result.dropped).toEqual({ segment_limit: 2 });
  } finally {
    db.close();
    await rm(stateDir, { recursive: true, force: true });
  }
});
