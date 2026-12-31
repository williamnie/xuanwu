import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshot } from "../backup/snapshot.ts";
import { Store } from "../db.ts";

const tables = ["source_events", "source_offsets", "source_inbox", "matters", "matter_events",
  "matter_intents", "matter_links", "matter_obligations", "matter_relations"];
const grant = { id: 91, kind: "once", action: "job_code", args: '{"then":"deploy"}', state: "done",
  cause: "{}", spec: "{}", print: "", created_at: 1, updated_at: 2 };

for (const old of [false, true]) test(`S0 ${old ? "旧批准库" : "空库"}和恢复副本都能重复打开，原记录与授权范围不变`, () => {
  const home = mkdtempSync(join(tmpdir(), "matter-migrate-"));
  const dir = join(home, "core"), file = join(dir, "xuanwu.db");
  try {
    if (old) {
      mkdirSync(dir);
      // 直接造旧表，避免在旧样本上提前运行待测迁移。
      const db = new Database(file, { create: true });
      try {
        db.run(`create table grants(id integer primary key,kind text,action text,args text,state text,
          cause text,spec text,print text,created_at integer,updated_at integer);
          pragma user_version=37`);
        db.query("insert into grants values(?,?,?,?,?,?,?,?,?,?)").run(...Object.values(grant));
      } finally { db.close(); }
    }
    for (let i = 0; i < 4; i++) {
      if (i === 2) {
        snapshot({ home, dir }, Date.parse("2027-03-08T14:00:00+08:00"));
        const restored = Bun.spawnSync([process.execPath, "--no-env-file", "run", join(import.meta.dir, "../backup/restore.ts"), "--dir", dir],
          { env: { HOME: home, PATH: process.env.PATH } });
        expect(restored.exitCode).toBe(0);
      }
      const db = new Store(file);
      try {
        expect(db.get("pragma user_version")?.user_version).toBe(old ? 37 : 0);
        expect(db.all("select * from grants")).toEqual(old ? [grant] : []);
        const names = db.all("select name from sqlite_master where type='table'").map(row => row.name);
        expect(names).toEqual(expect.arrayContaining(tables));
        for (const table of tables) db.all(`select rowid from ${table}`);
        expect(db.get("select version from matter_schema")).toEqual({ version: 1 });
        if (!i) db.insert("matters", { id: "M1", goal: "DEV sk-pretend-only-9237184334567", updated_at: 1 });
        expect(db.all("select id,goal,rev,last_seq from matters")).toEqual([
          { id: "M1", goal: i < 2 ? "DEV sk-pretend-only-9237184334567" : "DEV [已隐藏]", rev: 1, last_seq: 0 },
        ]);
      } finally { db.close(); }
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});
