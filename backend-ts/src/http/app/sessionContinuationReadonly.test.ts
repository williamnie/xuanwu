import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { useTempDirs, useDatabaseCleanup } from "../../testing/harness.ts";
import { createDefaultRouter } from "../server.ts";

const directory = useTempDirs("continuation-readonly-");
const track = useDatabaseCleanup();

test("route construction is read-only on writable, query_only, and separate read-only connections and never cancels in-flight messages", async () => {
  const stateDir = await directory();
  const writer = track(await openDatabase({ stateDir, dbPath: join(stateDir,"runner.db") }));
  writer.sqlite.run("insert into external_agent_messages(id,session_key,client_message_id,device_id,cwd,text,status,created_at,updated_at) values('pending','codex:fixture','client-1','fixture-hook','/tmp','test','running','before','before')");
  const reader = track(await openDatabase({ readonlyImportPath: writer.path }));
  for (const connection of [writer, reader]) {
    const changes = () => (connection.sqlite.query("select total_changes() as n").get() as {n:number}).n;
    const before = changes();
    expect(() => createDefaultRouter({ database: connection })).not.toThrow();
    const router = createDefaultRouter({ database: connection, readDatabase: reader });
    expect((await router.handle(new Request("http://test/api/works"))).status).toBe(200);
    expect(changes()).toBe(before);
    expect(connection.sqlite.query("select status,reason,updated_at from external_agent_messages where id='pending'").get()).toEqual({status:"running",reason:"",updated_at:"before"});
  }
  writer.sqlite.run("pragma query_only=on");
  expect(() => createDefaultRouter({ database: writer })).not.toThrow();
  expect(writer.sqlite.query("select status from external_agent_messages where id='pending'").get()).toEqual({status:"running"});
});
