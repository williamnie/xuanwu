import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { migrations } from "./index.ts";
import { piMemoryImportCandidatesMigration } from "./104_pi_memory_import_candidates.ts";

test("128 backfills historical candidates with local and preserves decisions while collapsing duplicate hashes", () => {
  const db = new Database(":memory:");
  try {
    db.run(piMemoryImportCandidatesMigration.sql);
    for (const [file, status] of [["a", "new"], ["b", "ignored"]]) db.run(`insert into pi_memory_import_candidates
      (origin,file,content_hash,content,suggested_kind,status,scanned_at) values ('codex',?,'hash','内容','workflow',?,'now')`, [file!, status!]);
    const migration = migrations.find(m => m.id === "128_pi_memory_import_machine");
    expect(migration).toBeDefined();
    db.run(migration!.sql);
    expect(db.query("select machine, status from pi_memory_import_candidates").all()).toEqual([{ machine: "local", status: "ignored" }]);
  } finally { db.close(); }
});
