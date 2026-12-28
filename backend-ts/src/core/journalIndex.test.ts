import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "./db.ts";

test("每一格都要查的记号走索引，流水再长也不整张翻", () => {
  const dir = mkdtempSync(join(tmpdir(), "xw-journal-"));
  const store = new Store(join(dir, "xuanwu.db"));
  try {
    const plan = store.all("explain query plan select 1 from journal where kind='mark' and text=?", "x").map(row => row.detail).join("\n");
    expect(plan).toContain("SEARCH journal USING");
    expect(plan).toContain("journal_mark");
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
