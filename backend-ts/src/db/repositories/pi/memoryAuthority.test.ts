import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../database.ts";
import { useDatabaseCleanup } from "../../../testing/harness.ts";
import { getPiMemoryItem } from "../pi.ts";
import { mapPiMemoryItem, memoryAuthorityRank, normalizeCreate, normalizeUpdate } from "./memoryItemsModel.ts";

const trackDatabase = useDatabaseCleanup();

const ROW = {
  id: "m1", scope: "person", scope_id: "src:p", kind: "person_fact", content: "x", source_type: "inbox_triage",
  source_id: "src", confidence: "medium", pinned: 0, disabled: 0, memory_type: "source", layer: "long_term",
  citation_type: "", citation_id: "", citation_label: "", citation_url: "", authority: "source_inferred",
  authorized_by: "", authorized_at: "", memory_key: "k", occurrence_count: 1, last_seen_at: "",
  revision: 1, created_at: "2026-10-31T00:00:00Z", updated_at: "2026-10-31T00:00:00Z"
};

test("source_inferred is preserved on read/write and is never normalized to user_explicit", () => {
  expect(mapPiMemoryItem(ROW).authority).toBe("source_inferred");
  expect(normalizeCreate({ ...ROW }).authority).toBe("source_inferred");
  expect(normalizeUpdate({ authority: "source_inferred" }).authority).toBe("source_inferred");
  // 空值仍归一为最弱的 advisory；未知值报错而不是被提升。
  expect(mapPiMemoryItem({ ...ROW, authority: "" }).authority).toBe("advisory");
  expect(() => mapPiMemoryItem({ ...ROW, authority: "made_up" })).toThrow("authority must be one of");
  expect(memoryAuthorityRank("source_inferred")).toBeGreaterThan(memoryAuthorityRank("evidence_backed"));
  expect(memoryAuthorityRank("source_inferred")).toBeLessThan(memoryAuthorityRank("advisory"));
});

test("authority rank orders user_explicit > evidence_backed > source_inferred > advisory", () => {
  const shuffled = ["advisory", "source_inferred", "user_explicit", "evidence_backed"];
  expect(shuffled.sort((a, b) => memoryAuthorityRank(a) - memoryAuthorityRank(b)))
    .toEqual(["user_explicit", "evidence_backed", "source_inferred", "advisory"]);
});

test("person and inbox_chat scopes map to memory_type=source", () => {
  expect(normalizeCreate({ ...ROW, memory_type: "", scope: "person" }).memory_type).toBe("source");
  expect(normalizeCreate({ ...ROW, memory_type: "", scope: "inbox_chat" }).memory_type).toBe("source");
});

test("migration adds expires_at and managed_by with empty defaults; legacy upgrades leave source_inferred alone", async () => {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-bun-memory-authority-"));
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  try {
    db.sqlite.run(`insert into pi_memory_items (id, scope, scope_id, kind, content, source_type, authority, memory_key, confidence, created_at, updated_at)
      values ('legacy', 'global', 'runner', 'person_fact', 'x', 'manual', 'source_inferred', 'k', 'medium',
        '2026-10-31T00:00:00Z', '2026-10-31T00:00:00Z')`);
    // 087 迁移的旧行升级语句只匹配 advisory，不会把 source_inferred 提升为 user_explicit。
    db.sqlite.run(`update pi_memory_items set authority='user_explicit'
      where authority='advisory' and source_type in ('manual', 'manual_settings', 'action_proposal')`);
    const item = getPiMemoryItem(db, "legacy")!;
    expect(item.authority).toBe("source_inferred");
    expect(item.expires_at).toBe("");
    expect(item.managed_by).toBe("");
  } finally { db.close(); await rm(root, { recursive: true, force: true }); }
});
