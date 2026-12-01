import { expect, test } from "bun:test";
import { useTestDatabase } from "../testing/harness.ts";
import { createDeviceToken, scopedDevice } from "../http/app/deviceTokens.ts";
import { EventBus } from "../events/bus.ts";
import { recordAgentSessionReport } from "./externalAgentSessions.ts";
import { SessionContinuations } from "./sessionContinuations.ts";
import { EXPIRED_HOOK_REASON, INSTALL_HOOKS_REASON, replaceSessionHookDevice, resolveSessionHookDevice } from "./sessionHookDevices.ts";

const database = useTestDatabase("hook-replacements-");
const report = (db: Awaited<ReturnType<typeof database>>, deviceId: string) => {
  const id = crypto.randomUUID(), key = `codex:${id}`;
  recordAgentSessionReport(db, deviceId, { agent: "codex", session_id: id, cwd: "/home/test/project", event: "stop", text: "old", at: new Date().toISOString() });
  return key;
};
const hook = (db: Awaited<ReturnType<typeof database>>) => createDeviceToken(db, "same name", "agent_report", `session-hook:local:${crypto.randomUUID()}`);

test("replacement atomically rebinds only that old token's sessions and nonterminal messages, without reviving authentication", async () => {
  const db = await database();
  const old = createDeviceToken(db, "same name", "agent_report"), other = createDeviceToken(db, "same name", "agent_report"), next = hook(db);
  const key = report(db, old.device.id), unrelated = report(db, other.device.id);
  for (const status of ["sending", "running", "waiting_approval", "delivered", "completed", "failed"]) {
    db.sqlite.run("insert into external_agent_messages(id,session_key,client_message_id,device_id,cwd,text,status,created_at,updated_at) values(?,?,?,?,?,?,?,?,?)", [status,key,status,old.device.id,"/home/test/project","hello",status,"now","now"]);
  }
  expect(replaceSessionHookDevice(db, old.device.id, next.device.id)).toBe(true);
  expect(db.sqlite.query("select device_id from external_agent_sessions where id=?").get(key)).toEqual({ device_id: next.device.id });
  expect(db.sqlite.query("select device_id from external_agent_sessions where id=?").get(unrelated)).toEqual({ device_id: other.device.id });
  const rows = db.sqlite.query<{ status: string; device_id: string }, []>("select status,device_id from external_agent_messages").all();
  for (const row of rows) expect(row.device_id).toBe(["completed", "failed"].includes(row.status) ? old.device.id : next.device.id);
  expect(db.sqlite.query("select replaced_by from app_devices where id=?").get(old.device.id)).toEqual({ replaced_by: next.device.id });
  expect(scopedDevice(db, old.token)).toBeNull();
  expect(scopedDevice(db, next.token)?.scope).toBe("agent_report");
  expect(replaceSessionHookDevice(db, old.device.id, hook(db).device.id)).toBe(false);
});

test("a failed backfill rolls back revocation, replacement relation and session changes", async () => {
  const db = await database(), old = createDeviceToken(db,"old","agent_report"), next = hook(db), key = report(db,old.device.id);
  db.sqlite.run("insert into external_agent_messages(id,session_key,client_message_id,device_id,cwd,text,created_at,updated_at) values('pending',?,'client',?,'/home/test/project','text','now','now')",[key,old.device.id]);
  db.sqlite.run("create trigger fail_rebind before update of device_id on external_agent_messages begin select raise(abort,'test backfill failure'); end");
  expect(() => replaceSessionHookDevice(db,old.device.id,next.device.id)).toThrow("test backfill failure");
  expect(scopedDevice(db,old.token)?.id).toBe(old.device.id);
  expect(db.sqlite.query("select replaced_by from app_devices where id=?").get(old.device.id)).toEqual({replaced_by:""});
  expect(db.sqlite.query("select device_id from external_agent_sessions where id=?").get(key)).toEqual({device_id:old.device.id});
  expect(db.sqlite.query("select device_id from external_agent_messages where id='pending'").get()).toEqual({device_id:old.device.id});
});

test("resolution follows only one revoked agent_report replacement, is read-only, and cannot follow a revoked intermediate", async () => {
  const db=await database(), first=createDeviceToken(db,"first","agent_report"), middle=hook(db), last=hook(db);
  db.sqlite.run("update app_devices set revoked_at='revoked',replaced_by=? where id=?",[middle.device.id,first.device.id]);
  const key=report(db,first.device.id);
  const changes=()=> (db.sqlite.query("select total_changes() as n").get() as {n:number}).n;
  const before=changes();
  expect(resolveSessionHookDevice(db,first.device.id)).toMatchObject({owner:"local",deviceId:middle.device.id});
  expect(changes()).toBe(before);
  let sends=0;
  const service=new SessionContinuations({database:db,bus:new EventBus(),local:{inspect:async()=>({can_reply:true,delivery:"resume"}),send:async input=>{sends++;return{message_id:input.message_id,status:"completed"};}}});
  expect((await service.capability(key)).can_reply).toBe(true);
  await service.send(key,"hello","one-hop-message");
  expect(db.sqlite.query("select device_id from external_agent_messages where client_message_id='one-hop-message'").get()).toEqual({device_id:middle.device.id});
  for(let i=0;i<20&&sends===0;i++) await Bun.sleep(1);
  expect(sends).toBe(1);
  db.sqlite.run("update app_devices set revoked_at='revoked',replaced_by=? where id=?",[last.device.id,middle.device.id]);
  expect(resolveSessionHookDevice(db,first.device.id)).toMatchObject({owner:null,reason:EXPIRED_HOOK_REASON()});
  expect(resolveSessionHookDevice(db,middle.device.id)).toMatchObject({owner:"local",deviceId:last.device.id});
  expect(await service.capability(key)).toEqual({can_reply:false,reason:EXPIRED_HOOK_REASON()});
});

test("replacement lookup never crosses scopes or trusts missing/revoked/unowned targets", async () => {
  const db=await database(), source=createDeviceToken(db,"old","agent_report"), app=createDeviceToken(db,"phone"), active=hook(db), unowned=createDeviceToken(db,"unowned","agent_report");
  for(const next of [app.device.id,unowned.device.id,"missing"]){
    db.sqlite.run("update app_devices set revoked_at='revoked',replaced_by=? where id=?",[next,source.device.id]);
    expect(resolveSessionHookDevice(db,source.device.id).owner).toBeNull();
  }
  db.sqlite.run("update app_devices set revoked_at='',replaced_by=? where id=?",[active.device.id,source.device.id]);
  expect(resolveSessionHookDevice(db,source.device.id)).toMatchObject({owner:null,reason:INSTALL_HOOKS_REASON()});
  db.sqlite.run("update app_devices set revoked_at='revoked',replaced_by=? where id=?",[active.device.id,app.device.id]);
  expect(resolveSessionHookDevice(db,app.device.id).owner).toBeNull();
  // Invalid new scope must fail without touching the old credential or its sessions.
  db.sqlite.run("update app_devices set revoked_at='',replaced_by='' where id=?",[source.device.id]);
  expect(()=>replaceSessionHookDevice(db,source.device.id,app.device.id)).toThrow("invalid hook replacement");
  expect(scopedDevice(db,source.token)?.id).toBe(source.device.id);
  db.sqlite.run("update app_devices set revoked_at='revoked',replaced_by=? where id=?",[source.device.id,source.device.id]);
  expect(resolveSessionHookDevice(db,source.device.id).owner).toBeNull();
});

test("capability and send distinguish unknown/active legacy from expired credentials without guessing ownership", async () => {
  const db=await database(), old=createDeviceToken(db,"old","agent_report"), key=report(db,old.device.id);
  const service=new SessionContinuations({database:db,bus:new EventBus(),local:{inspect:async()=>{throw new Error("must not inspect untrusted ownership");},send:async()=>{throw new Error("must not send");}}});
  expect(await service.capability(key)).toEqual({can_reply:false,reason:INSTALL_HOOKS_REASON()});
  db.sqlite.run("update app_devices set revoked_at='revoked' where id=?",[old.device.id]);
  expect(await service.capability(key)).toEqual({can_reply:false,reason:EXPIRED_HOOK_REASON()});
  await expect(service.send(key,"hello","expired-message")).rejects.toThrow(EXPIRED_HOOK_REASON());
  db.sqlite.run("update external_agent_sessions set device_id='unknown' where id=?",[key]);
  expect(await service.capability(key)).toEqual({can_reply:false,reason:INSTALL_HOOKS_REASON()});
});
