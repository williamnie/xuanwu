import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshot } from "../backup/snapshot.ts";
import { Store } from "../db.ts";
import { linkMatter, recordFacts } from "../matters/store.ts";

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
        expect(db.get("select version from matter_schema")).toEqual({ version: 6 });
        if (!i) db.insert("matters", { id: "M1", goal: "DEV sk-pretend-only-9237184334567", updated_at: 1 });
        expect(db.all("select id,goal,rev,last_seq from matters")).toEqual([
          { id: "M1", goal: i < 2 ? "DEV sk-pretend-only-9237184334567" : "DEV [已隐藏]", rev: 1, last_seq: 0 },
        ]);
      } finally { db.close(); }
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("从事项库 v1 补齐去重依据，保留不连续的来源编号、原信关联及处理状态", () => {
  const dir = mkdtempSync(join(tmpdir(), "matter-v1-")), file = join(dir, "xuanwu.db");
  try {
    const old = new Database(file, { create: true });
    try {
      old.run(`
        create table matter_schema(id integer primary key, version integer not null);
        insert into matter_schema values(1,1);
        create table source_events (
          id integer primary key, source text, account_key text, kind text, native_id text, revision text,
          actor_key text, chat_key text, origin text, direction text, recipient_key text,
          occurred_at integer, received_at integer, ref text, unavailable text, analysis text,
          unique(source,account_key,kind,native_id,revision)
        );
        insert into source_events values(7,'fixture','A','chat','m1','1','P1','C1','other','incoming','A',1,2,'ref:1',null,'ignored');
        insert into source_events values(19,'fixture','A','chat','m2','1','P1','C1','other','incoming','A',3,4,'ref:2',null,'pending');
        create table source_inbox(source_id integer references source_events(id), inbox_id integer, primary key(source_id,inbox_id));
        insert into source_inbox values(7,11),(19,11);
      `);
    } finally { old.close(); }
    for (let i = 0; i < 2; i++) {
      const db = new Store(file);
      try {
        expect(db.all("pragma foreign_key_check")).toEqual([]);
        const fact = { v: 1, source: "fixture", accountKey: "A", kind: "chat", nativeId: "m1", revision: "1",
          actorKey: "P1", chatKey: "C1", origin: "other", direction: "incoming", recipientKey: "A",
          occurredAt: 1, receivedAt: 5, ref: "ref:1", text: "收到" } as const;
        expect(recordFacts(db, [fact, { ...fact, nativeId: "m2", ref: "ref:2", occurredAt: 3 }])).toEqual([7, 19]);
        expect(db.all(`select s.id,s.analysis from source_events s join source_inbox i on s.id=i.source_id
          where i.inbox_id=11 order by s.id`)).toEqual([{ id: 7, analysis: "ignored" }, { id: 19, analysis: "pending" }]);
        const next = { source: "fixture", accountKey: "A", objectKey: "chat", cursor: "m3", coveredThrough: 5, gap: null };
        const ids = recordFacts(db, [{ ...fact, nativeId: "m3", ref: "ref:3", occurredAt: 5 }], {
          matter: { id: "M1", goal: "检查 DEV" }, offset: { previous: null, next },
        });
        expect(ids).toEqual([20]);
        linkMatter(db, "M1", { type: "attempt", entityId: "fixture:1", role: "owner", fromRev: 1 });
        expect(db.all("select last_seq from matters")).toEqual([{ last_seq: 1 }]);
        expect(db.all("select source_id,status from matter_events")).toEqual([{ source_id: 20, status: "pending" }]);
        expect(db.all("select cursor from source_offsets")).toEqual([{ cursor: "m3" }]);
        expect(db.all("select entity_id from matter_links")).toEqual([{ entity_id: "fixture:1" }]);
        expect(db.all("select name from sqlite_master where type='table'").map(r => r.name)).toEqual(expect.arrayContaining(tables));
        expect(db.all("select name from sqlite_master where type='index'").map(r => r.name)).toEqual(expect.arrayContaining([
          "source_chat_time", "source_actor_time", "source_pending", "source_inbox_reverse", "matters_due", "matter_event_source",
          "matter_pending", "matter_intent_history", "matter_link_reverse", "matter_attempt_owner", "matter_obligation_due", "matter_relation_reverse",
        ]));
        expect(db.get("select version from matter_schema")).toEqual({ version: 6 });
      } finally { db.close(); }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
