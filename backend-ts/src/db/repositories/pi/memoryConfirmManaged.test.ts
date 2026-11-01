import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../database.ts";
import { useDatabaseCleanup } from "../../../testing/harness.ts";
import {
  confirmInferredMemory, createPiMemoryItem, deletePiMemoryItem, getPiMemoryItem, listPiMemoryHistory,
  listPiMemoryItems, rejectInferredMemory, rememberPiMemoryItem, updatePiMemoryItem
} from "../pi.ts";
import { rememberInferredMemory, type InferredMemorySegment } from "../../../pi/memory/inferredMemory.ts";
import { applyPiMemoryBatchAction } from "../../../pi/memory/memoryLifecycle.ts";

// 全部为构造数据。
const trackDatabase = useDatabaseCleanup();
const SEGMENT: InferredMemorySegment = { source: "src-test", inboxChatID: 7, senders: ["person-a"] };

async function withDatabase(run: (db: RunnerDatabase) => void | Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-bun-memory-confirm-"));
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  try { await run(db); } finally { db.close(); await rm(root, { recursive: true, force: true }); }
}

function inferred(db: RunnerDatabase, text = "答应周五前发报告") {
  const item = rememberInferredMemory(db, SEGMENT, [{ text, kind: "commitment" }]).written[0];
  if (!item) throw new Error("inferred memory not written");
  return item;
}

const MANAGED = {
  id: "rule-mem", scope: "global", scope_id: "runner", kind: "workflow", content: "构建失败自动重试一次",
  memory_key: "autonomy.rule.r1", authority: "user_explicit", source_type: "autonomy_rule", source_id: "r1",
  managed_by: "autonomy_rule", authorized_by: "rule:r1", layer: "long_term"
} as const;

describe("TD-4 section 7: confirm and reject inferred memory", () => {
  test("confirm upgrades to user_explicit with revision+1, authorization and history", async () => {
    await withDatabase((db) => {
      const before = inferred(db);
      const after = confirmInferredMemory(db, before.id, { confirmedBy: "manual_settings" });
      expect(after.authority).toBe("user_explicit");
      expect(after.revision).toBe(before.revision + 1);
      expect(after.authorized_by).toBe("manual_settings");
      expect(after.authorized_at).not.toBe("");
      expect(after.content).toBe(before.content);
      expect(after.disabled).toBe(0);
      const history = listPiMemoryHistory(db, before.id);
      expect(history.map((entry) => entry.operation)).toEqual(["create", "confirm"]);
      expect(history[0]!.snapshot.authority).toBe("source_inferred");
      expect(history[1]!.snapshot.authority).toBe("user_explicit");
    });
  });

  test("confirm can carry edited content; the old text stays in history", async () => {
    await withDatabase((db) => {
      const before = inferred(db);
      const after = confirmInferredMemory(db, before.id, { confirmedBy: "manual_settings", content: "答应周四前发报告", expectedRevision: before.revision });
      expect(after).toMatchObject({ authority: "user_explicit", content: "答应周四前发报告", revision: before.revision + 1 });
      expect(listPiMemoryHistory(db, before.id)[0]!.snapshot.content).toBe("答应周五前发报告");
    });
  });

  test("confirmed memory is no longer overwritten by later inference of the same key", async () => {
    await withDatabase((db) => {
      const item = inferred(db);
      confirmInferredMemory(db, item.id, { confirmedBy: "manual_settings" });
      const again = rememberInferredMemory(db, SEGMENT, [{ text: "答应周五前发报告", kind: "commitment" }]);
      expect(again.written).toEqual([]);
      expect(again.rejected[0]!.reason).toContain("cannot overwrite user_explicit");
      expect(getPiMemoryItem(db, item.id)!.authority).toBe("user_explicit");
    });
  });

  test("confirm refuses non-inferred, rejected, stale-revision and empty-confirmer requests", async () => {
    await withDatabase((db) => {
      const user = createPiMemoryItem(db, { id: "u", scope: "global", scope_id: "runner", kind: "user_preference",
        content: "中文回复", authority: "user_explicit", source_type: "manual_settings", memory_key: "user.lang" });
      expect(() => confirmInferredMemory(db, user.id, { confirmedBy: "manual_settings" })).toThrow("only source_inferred");
      const item = inferred(db);
      expect(() => confirmInferredMemory(db, item.id, { confirmedBy: "" })).toThrow("confirming user");
      expect(() => confirmInferredMemory(db, item.id, { confirmedBy: "u", expectedRevision: 99 })).toThrow("revision conflict");
      rejectInferredMemory(db, item.id);
      expect(() => confirmInferredMemory(db, item.id, { confirmedBy: "u" })).toThrow("cannot be confirmed");
    });
  });

  test("reject disables, suppresses and blocks the same key from being written again", async () => {
    await withDatabase((db) => {
      const item = inferred(db);
      const rejected = rejectInferredMemory(db, item.id);
      expect(rejected).toMatchObject({ disabled: 1, authority: "source_inferred", revision: item.revision + 1 });
      expect(listPiMemoryHistory(db, item.id).map((entry) => entry.operation)).toEqual(["create", "reject"]);
      expect(rejectInferredMemory(db, item.id).revision).toBe(rejected.revision);
      const again = rememberInferredMemory(db, SEGMENT, [{ text: "答应周五前发报告", kind: "commitment" }]);
      expect(again.written).toEqual([]);
      expect(again.rejected[0]!.reason).toContain("explicit user re-enable required");
      // 即使之后被遗忘，抑制仍在，同 key 推断仍不能写回。
      deletePiMemoryItem(db, item.id);
      expect(rememberInferredMemory(db, SEGMENT, [{ text: "答应周五前发报告", kind: "commitment" }]).written).toEqual([]);
      expect(listPiMemoryItems(db)).toEqual([]);
    });
  });

  test("reject only applies to source_inferred memory", async () => {
    await withDatabase((db) => {
      const user = createPiMemoryItem(db, { id: "u", scope: "global", scope_id: "runner", kind: "user_preference",
        content: "中文回复", authority: "user_explicit", source_type: "manual_settings", memory_key: "user.lang" });
      expect(() => rejectInferredMemory(db, user.id)).toThrow("only source_inferred");
      expect(getPiMemoryItem(db, user.id)!.disabled).toBe(0);
    });
  });
});

describe("TD-4 section 9: managed memory is guarded at the repository layer", () => {
  test("only the rule owner can create managed memory, and only in the rule-view shape", async () => {
    await withDatabase((db) => {
      expect(() => createPiMemoryItem(db, MANAGED)).toThrow("only autonomy_rule can write managed memory");
      expect(() => createPiMemoryItem(db, { ...MANAGED, managed_by: "someone" }, { managedBy: "someone" })).toThrow("managed_by must be one of");
      expect(() => createPiMemoryItem(db, { ...MANAGED, kind: "decision" }, { managedBy: "autonomy_rule" })).toThrow("must be global user_explicit workflow");
      expect(() => rememberPiMemoryItem(db, { ...MANAGED })).toThrow("only autonomy_rule can write managed memory");
      expect(listPiMemoryItems(db)).toEqual([]);
      expect(createPiMemoryItem(db, MANAGED, { managedBy: "autonomy_rule" }).managed_by).toBe("autonomy_rule");
    });
  });

  test("edit, disable, pin, remember-merge, forget and batch actions without the owner are rejected", async () => {
    await withDatabase((db) => {
      const managed = createPiMemoryItem(db, MANAGED, { managedBy: "autonomy_rule" });
      expect(() => updatePiMemoryItem(db, managed.id, { content: "改掉" })).toThrow("managed by autonomy_rule");
      expect(() => updatePiMemoryItem(db, managed.id, { disabled: 1 })).toThrow("managed by autonomy_rule");
      expect(() => updatePiMemoryItem(db, managed.id, { pinned: 1 })).toThrow("managed by autonomy_rule");
      expect(() => updatePiMemoryItem(db, managed.id, { managed_by: "" })).toThrow("managed by autonomy_rule");
      // 整理/合并走 remember 同 key 写入；反思以 evidence_backed + correction 形式写入。
      expect(() => rememberPiMemoryItem(db, { ...MANAGED, managed_by: undefined, content: "合并后的正文" })).toThrow("managed by autonomy_rule");
      expect(() => rememberPiMemoryItem(db, { ...MANAGED, managed_by: undefined, authority: "evidence_backed", content: "{}" },
        { correction: { expected_revision: 1, disposition: "disable", reason: "反思认为过时" } })).toThrow("managed by autonomy_rule");
      expect(() => deletePiMemoryItem(db, managed.id)).toThrow("managed by autonomy_rule");
      expect(applyPiMemoryBatchAction(db, { action: "disable", ids: [managed.id] })).toEqual({ action: "disable", skipped: [managed.id], updated: [] });
      expect(applyPiMemoryBatchAction(db, { action: "forget", ids: [managed.id] })).toEqual({ action: "forget", forgotten: [], skipped: [managed.id] });
      expect(getPiMemoryItem(db, managed.id)).toEqual(managed);
      expect(listPiMemoryHistory(db, managed.id).map((entry) => entry.operation)).toEqual(["create"]);
    });
  });

  test("an ordinary memory cannot be turned into a managed one, and confirm/reject skip managed memory", async () => {
    await withDatabase((db) => {
      const plain = createPiMemoryItem(db, { ...MANAGED, id: "plain", memory_key: "plain.key", managed_by: "", source_type: "manual_settings" });
      expect(() => updatePiMemoryItem(db, plain.id, { managed_by: "autonomy_rule" })).toThrow("managed_by is stable");
      const managed = createPiMemoryItem(db, MANAGED, { managedBy: "autonomy_rule" });
      expect(() => confirmInferredMemory(db, managed.id, { confirmedBy: "u" })).toThrow("managed by autonomy_rule");
      expect(() => rejectInferredMemory(db, managed.id)).toThrow("managed by autonomy_rule");
    });
  });

  test("the rule owner can still sync and remove its managed memory", async () => {
    await withDatabase((db) => {
      const managed = createPiMemoryItem(db, MANAGED, { managedBy: "autonomy_rule" });
      const synced = updatePiMemoryItem(db, managed.id, { content: "构建失败自动重试两次" }, { managedBy: "autonomy_rule" });
      expect(synced).toMatchObject({ content: "构建失败自动重试两次", revision: managed.revision + 1, managed_by: "autonomy_rule" });
      expect(() => updatePiMemoryItem(db, managed.id, { kind: "decision" }, { managedBy: "autonomy_rule" })).toThrow("must be global user_explicit workflow");
      expect(deletePiMemoryItem(db, managed.id, { managedBy: "autonomy_rule" })).toBe(true);
    });
  });
});
