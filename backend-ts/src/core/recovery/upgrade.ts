import { Database } from "bun:sqlite";
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Problem, verifyDatabase } from "../backup/archive.ts";
import { exclusive, Store } from "../db.ts";
import { checkVersion, freeze } from "./barrier.ts";

/** 快照与预演使用不同文件。只有完整、能升级的库才允许进入正式迁移事务。 */
export function upgrade(dir: string, before: number, expires: number) {
  const path = join(dir, "xuanwu.db"), lock = exclusive(path + ".lock");
  let backup: string;
  try {
    const root = join(dir, "backup");
    if (lstatSync(root, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Problem("升级备份目录不能是链接");
    mkdirSync(root, { mode: 0o700, recursive: true });
    const folder = mkdtempSync(join(root, "recovery-"));
    backup = join(folder, "xuanwu.db");
    const original = new Database(path, { readonly: true });
    try {
      original.query("vacuum into ?").run(backup);
      chmodSync(backup, 0o600);
    } finally { original.close(); }
    verifyDatabase(backup, "xuanwu.db");
    if (checkVersion(backup) !== before) throw new Problem("备份版本不一致，未升级");
    const sandbox = mkdtempSync(join(folder, "trial-"));
    try {
      const file = join(sandbox, "xuanwu.db");
      copyFileSync(backup, file);
      const test = new Store(file);
      try {
        if (test.get("pragma foreign_key_check") || test.get("select version from matter_schema where id=1")?.version !== 6)
          throw new Problem("试升级未通过，原库仍暂停");
      } finally { test.close(); }
    } finally { rmSync(sandbox, { recursive: true, force: true }); }
  } finally { lock.close(); }
  if (Date.now() >= expires) throw new Problem("核对期间许可已失效，原库仍暂停");
  const store = new Store(path);
  try {
    const after = store.get("select version from matter_schema where id=1")?.version;
    if (after !== 6 || store.get("pragma foreign_key_check")) throw new Problem("请用升级前的备份核实当前库");
    return { mode: "upgraded", before, after, backup, epoch: freeze(dir) };
  } finally { store.close(); }
}
