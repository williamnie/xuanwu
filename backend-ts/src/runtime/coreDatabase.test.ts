import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openDatabase, WRITER_BUSY_TIMEOUT_MS } from "../db/database.ts";
import { useDatabaseCleanup, useTempDirs } from "../testing/harness.ts";
import { openCoreDatabase } from "./coreDatabase.ts";

const tempDir = useTempDirs("xuanwu-core-startup-");
const trackDatabase = useDatabaseCleanup();

async function seededOptions() {
  const stateDir = await tempDir();
  const dbPath = join(stateDir, "runner.db");
  const database = await openDatabase({ dbPath, stateDir });
  database.close();
  return { dbPath, stateDir };
}

describe("Core database startup", () => {
  test("yields and retries a temporary writer lock without increasing runtime lock waits", async () => {
    const options = await seededOptions();
    const blocker = new Database(options.dbPath);
    blocker.run("begin immediate");
    let locked = true;
    const release = setTimeout(() => {
      blocker.run("rollback");
      locked = false;
    }, WRITER_BUSY_TIMEOUT_MS + 50);
    try {
      const database = trackDatabase(await openCoreDatabase(options, { windowMs: 2_000 }));
      expect(locked).toBe(false);
      expect(database.sqlite.query("pragma busy_timeout").get()).toEqual({ timeout: WRITER_BUSY_TIMEOUT_MS });
      expect(database.sqlite.query("select count(*) as count from pi_agents").get()).toEqual({ count: 1 });
    } finally {
      clearTimeout(release);
      if (locked) blocker.run("rollback");
      blocker.close();
    }
  });

  test("stops retrying a persistent lock and can reopen after the lock is released", async () => {
    const options = await seededOptions();
    const blocker = new Database(options.dbPath);
    blocker.run("begin immediate");
    try {
      await expect(openCoreDatabase(options, { windowMs: 300, delayMs: 10 }))
        .rejects.toMatchObject({ code: "SQLITE_BUSY" });
    } finally {
      blocker.run("rollback");
      blocker.close();
    }
    const database = trackDatabase(await openCoreDatabase(options));
    expect(database.sqlite.query("select count(*) as count from pi_agents").get()).toEqual({ count: 1 });
  });

  test("fails immediately for non-contention errors", async () => {
    const stateDir = await tempDir();
    const dbPath = join(stateDir, "invalid.db");
    await writeFile(dbPath, "not a sqlite database");
    await expect(openCoreDatabase({ dbPath, stateDir })).rejects.toMatchObject({ code: "SQLITE_NOTADB" });
  });
});


test("Core startup fails interrupted continuations once, preserves terminal records, and generic opens never recover", async () => {
  const options = await seededOptions();
  const seed = await openDatabase(options);
  const at = "2026-01-01T00:00:00.000Z";
  const statuses = ["sending", "delivered", "running", "waiting_approval", "completed", "failed"];
  for (const status of statuses) seed.sqlite.run(
    "insert into external_agent_messages(id,session_key,client_message_id,device_id,cwd,text,status,reason,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?)",
    [status, "codex:startup", status, "fixture-hook", "/tmp", "test", status, "original reason", at, at]
  );
  seed.close();
  // Agentic and tooling use generic opens; they cannot cancel active Core work.
  const generic = await openDatabase(options);
  expect(generic.sqlite.query("select status from external_agent_messages where id='running'").get()).toEqual({status:"running"});
  generic.close();
  const started = Date.now();
  const core = trackDatabase(await openCoreDatabase(options));
  const records = core.sqlite.query<{id:string;status:string;reason:string;updated_at:string},[]>("select id,status,reason,updated_at from external_agent_messages").all();
  for (const row of records) {
    if (["completed", "failed"].includes(row.id)) expect(row).toEqual({id:row.id,status:row.id,reason:"original reason",updated_at:at});
    else {
      expect(row.status).toBe("failed");
      expect(row.reason).toContain("服务已重启，投递结果未知");
      expect(row.reason).toContain("不会自动重发");
      expect(Date.parse(row.updated_at)).toBeGreaterThanOrEqual(started);
    }
  }
  // No turn or re-delivery is synthesized during recovery.
  expect(core.sqlite.query("select count(*) as n from external_agent_turns").get()).toEqual({n:0});
  core.sqlite.run("insert into external_agent_messages(id,session_key,client_message_id,device_id,cwd,text,created_at,updated_at) values('after-startup','codex:startup','new','fixture-hook','/tmp','live',?,?)",[at,at]);
  const observer = trackDatabase(await openDatabase(options));
  expect(observer.sqlite.query("select status from external_agent_messages where id='after-startup'").get()).toEqual({status:"sending"});
});
