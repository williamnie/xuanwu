import { expect, test } from "bun:test";
import { autonomyFixture } from "../pi/piInboxAutonomy.testFixture.ts";
import { createDeviceToken } from "./deviceTokens.ts";
import { flushAppPush } from "../../app/appPush.ts";
import { writeUserSchedule } from "../../pi/contact/userSchedule.ts";
import { createInboxDecision } from "../../db/repositories/inbox/inboxDecisions.ts";
import { createInboxTriageRun } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { runPendingDigestOnce } from "../../pi/contact/pendingDigest.ts";
const setup = autonomyFixture("xuanwu-push-test-");

test("push token is device scoped, moves on re-pairing, clears on logout and revocation", async () => {
  const f = await setup(), one = createDeviceToken(f.db,"one"), two = createDeviceToken(f.db,"two");
  const register = (token: string, value: unknown) => f.call('/api/app/push-token', {method:'POST',headers:{authorization:`Bearer ${token}`},json:{token:value}});
  expect((await register("master","fake")).status).toBe(401);
  expect((await register(one.token,"fake")).status).toBe(200);
  expect((await register(one.token,{body:"not a token"})).status).toBe(400);
  await register(two.token,"fake");
  expect(f.db.sqlite.query<{push_token:string},[string]>("select push_token from app_devices where id=?").get(one.device.id)?.push_token).toBe("");
  await register(two.token,null);
  await register(one.token,"fake");
  await f.call(`/api/auth/devices/${one.device.id}`,{method:'DELETE'});
  expect((await register(one.token,"fake")).status).toBe(401);
  expect(f.db.sqlite.query("select 1 from app_devices where push_token<>''").get()).toBeNull();
});

test("decide edges push once, online cards and reports do not push; invalid tokens are cleared", async () => {
  const f = await setup(); const device = createDeviceToken(f.db,"test");
  writeUserSchedule(f.db,{off_duty:{hold_notices:false}});
  f.db.sqlite.run("update app_devices set push_token='fake',online_until=?",[Date.now()+90_000]);
  const sent: string[] = [];
  const sender = {send: async (_token:string,card:string) => {sent.push(card);return 'UNREGISTERED' as const;}};
  f.inboxProposal(); await flushAppPush(f.db,sender);
  expect(sent).toHaveLength(0);
  expect(runPendingDigestOnce(f.db).status).toBe('skipped');
  f.db.sqlite.run("update app_devices set online_until=0");
  await flushAppPush(f.db,sender); expect(sent).toHaveLength(0);
  f.inboxProposal(); await flushAppPush(f.db,sender); await flushAppPush(f.db,sender);
  expect(sent).toHaveLength(1);
  expect(f.db.sqlite.query<{push_token:string},[string]>("select push_token from app_devices where id=?").get(device.device.id)?.push_token).toBe('');
  expect(JSON.stringify(f.db.sqlite.query("select * from app_push_audit").all())).not.toContain('fake');
});

test("group mention bypasses quiet hours; one-minute coalescing uses stable chat identity", async () => {
  const f = await setup(); createDeviceToken(f.db,"test");
  f.db.sqlite.run("update app_devices set push_token='fake'");
  writeUserSchedule(f.db,{workdays:[],off_duty:{hold_notices:true}});
  f.db.sqlite.run("update external_events set raw_json=json_set(raw_json,'$.hints.mentions_self',json('true')) where id=?",[f.ids.g1!]);
  const triage = createInboxTriageRun(f.db,{inbox_chat_id:f.chats['group-x']!,first_event_id:f.ids.g1!,last_event_id:f.ids.g1!,trigger:'manual',prompt_version:'test'});
  const add = () => { const proposal=f.inboxProposal({chat:'group-x'}); createInboxDecision(f.db,{triage_run_id:triage.id,inbox_chat_id:f.chats['group-x']!,conclusion:'reminder',event_ids:[f.ids.g1!],proposal_id:proposal.id}); };
  const sent: unknown[]=[]; const sender={send:async (...args:unknown[])=>{sent.push(args);return 'OK' as const;}};
  const now = new Date();
  f.inboxProposal(); await flushAppPush(f.db,sender,now); expect(sent).toHaveLength(0);
  add(); await flushAppPush(f.db,sender,now); expect(sent).toHaveLength(1);
  add(); add(); await flushAppPush(f.db,sender,new Date(+now+30_000)); expect(sent).toHaveLength(1);
  await flushAppPush(f.db,sender,new Date(+now+61_000)); expect(sent).toHaveLength(2);
});

test("system and mobile push diagnostics expose only safe health fields", async () => {
  const f = await setup();
  for (const path of ['/api/system/app-push','/api/app/push-health']) {
    const result = await f.call(path);
    expect(result.body).toEqual({status:'not_configured',last_failure_at:null,next_attempt_at:null});
  }
  expect((await f.call('/api/health')).body.app_push.status).toBe('not_configured');
});
