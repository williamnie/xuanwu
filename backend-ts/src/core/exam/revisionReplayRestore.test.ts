import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshot } from "../backup/snapshot.ts";
import { Store } from "../db.ts";
import { readSourceOffset, recordFacts } from "../matters/store.ts";

test("R55 渠道游标相同但连续覆盖时间已前进，不能恢复成旧位置", () => {
  const home = mkdtempSync(join(tmpdir(), "xw-replay-"));
  const dir = join(home, "hub"), file = join(dir, "xuanwu.db");
  const earlier = { source: "fake", accountKey: "owner", objectKey: "chat", cursor: "stable", coveredThrough: 1, gap: null };
  const later = { ...earlier, coveredThrough: 2 };
  try {
    const db = new Store(file);
    try {
      recordFacts(db, [], { offset: { previous: null, next: earlier } });
      snapshot({ dir, home }, Date.now());
      recordFacts(db, [], { offset: { previous: earlier, next: later } });
    } finally { db.close(); }
    const result = Bun.spawnSync([process.execPath, "--no-env-file", "run", join(import.meta.dir, "../backup/restore.ts"), "--dir", dir],
      { env: { HOME: home, TMPDIR: tmpdir(), PATH: process.env.PATH } });
    expect(result.exitCode).not.toBe(0);
    const original = new Store(file);
    try { expect(readSourceOffset(original, later)).toEqual(later); }
    finally { original.close(); }
  } finally { rmSync(home, { recursive: true, force: true }); }
});
