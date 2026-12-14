import { expect, test, setSystemTime } from "bun:test";
import { autonomyFixture } from "../pi/piInboxAutonomy.testFixture.ts";
import { createDeviceToken } from "./deviceTokens.ts";
import { flushAppPush, testAppPush, startAppPush, appPushHealth } from "../../app/appPush.ts";
import { writeUserSchedule } from "../../pi/contact/userSchedule.ts";
import { createInboxDecision } from "../../db/repositories/inbox/inboxDecisions.ts";
import { createInboxTriageRun } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { runPendingDigestOnce } from "../../pi/contact/pendingDigest.ts";
import { markAppPresence } from "../../app/appPresence.ts";
import { FcmClient, type PushResult } from "../../app/fcm.ts";
import type { AppFeedUpdates, FeedListener } from "../../app/appFeedUpdates.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { registerAppPushRoutes } from "./appPushApi.ts";
import { createRouter } from "../router.ts";
import type { AppCard } from "../../app/appContract.ts";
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

test("online cards remain pending, background grace expires, invalid tokens are cleared", async () => {
  const f = await setup(); const device = createDeviceToken(f.db,"test");
  writeUserSchedule(f.db,{off_duty:{hold_notices:false}});
  f.db.sqlite.run("update app_devices set push_token='fake'");
  const request = new Request("http://hub.test", {headers:{authorization:`Bearer ${device.token}`}});
  const now = Date.now();
  markAppPresence(f.db, request, true, now);
  const sent: string[] = [];
  const sender = {send: async (_token:string,card:string) => {sent.push(card);return 'UNREGISTERED' as const;}};
  f.inboxProposal(); await flushAppPush(f.db,sender,new Date(now));
  expect(sent).toHaveLength(0);
  expect(f.db.sqlite.query("select pending from app_push_cards where kind='decide'").get()).toEqual({pending:1});
  expect(runPendingDigestOnce(f.db).status).toBe('skipped');
  markAppPresence(f.db, request, false, now+1000);
  await flushAppPush(f.db,sender,new Date(now+60_000)); expect(sent).toHaveLength(0);
  await flushAppPush(f.db,sender,new Date(now+61_000)); expect(sent).toHaveLength(1);
  await flushAppPush(f.db,sender,new Date(now+122_000)); expect(sent).toHaveLength(1);
  expect(f.db.sqlite.query<{push_token:string},[string]>("select push_token from app_devices where id=?").get(device.device.id)?.push_token).toBe('');
  expect(JSON.stringify(f.db.sqlite.query("select * from app_push_audit").all())).not.toContain('fake');
});

for (const expired of [false, true]) test(`worker flushes presence and heartbeat without feed changes (lease expiry=${expired})`, async () => {
  const f = await setup();
  writeUserSchedule(f.db,{off_duty:{hold_notices:false}});
  const device = createDeviceToken(f.db,"test");
  f.db.sqlite.run("update app_devices set push_token='fake'");
  const request = new Request("http://hub.test", {headers:{authorization:`Bearer ${device.token}`}});
  const now = Date.now();
  try {
    setSystemTime(now);
    markAppPresence(f.db, request, true);
    f.inboxProposal();
    const page = projectAppFeed(f.db).page;
    let listener!: FeedListener;
    const readPage = () => page;
    const updates: AppFeedUpdates = {readPage, readFreshPage:readPage, readCachedPage:readPage, subscribe: callback => { listener = callback; return () => {}; }};
    let calls=0;
    class Sender extends FcmClient { override async send(): Promise<PushResult> { calls++; return "OK"; } }
    startAppPush(f.db, updates, undefined, new Sender("unused"));
    await Bun.sleep(0);
    expect(calls).toBe(0);
    const offline = expired ? now+90_000 : now+1000;
    setSystemTime(offline);
    if (!expired) markAppPresence(f.db, request, false);
    const changes = () => f.db.sqlite.query<{ count: number }, []>("select total_changes() as count").get()!.count;
    const beforeGrace = changes();
    listener(readPage,{changed:false,heartbeat:true});
    await Bun.sleep(0);
    expect(calls).toBe(0);
    expect(changes()).toBe(beforeGrace);
    // flushAppPush 在设定时间上叠加真实流逝（currentTime），离宽限边界留 1 秒，机器忙时不越界。
    setSystemTime(offline+59_000);
    listener(readPage,{changed:false,heartbeat:true}); await Bun.sleep(0);
    expect(calls).toBe(0);
    expect(changes()).toBe(beforeGrace);
    setSystemTime(offline+60_001);
    listener(readPage,{changed:false,heartbeat:true}); await Bun.sleep(0);
    expect(calls).toBe(1);
  } finally { setSystemTime(); }
});

test("idle cached heartbeats and unchanged cache refreshes produce zero writes", async () => {
  const f = await setup();
  createDeviceToken(f.db,"test");
  f.db.sqlite.run("update app_devices set push_token='fake'");
  writeUserSchedule(f.db,{off_duty:{hold_notices:false}});
  f.inboxProposal();
  let page = projectAppFeed(f.db).page;
  const readPage = () => page;
  let listener!: FeedListener;
  const updates: AppFeedUpdates = {readPage,readFreshPage:readPage,readCachedPage:readPage,subscribe:callback=>{listener=callback;return()=>{};}};
  let calls=0;
  class Sender extends FcmClient { override async send(): Promise<PushResult> { calls++; return "OK"; } }
  startAppPush(f.db, updates, undefined, new Sender("unused"));
  await Bun.sleep(0);
  expect(calls).toBe(1);
  expect(f.db.sqlite.query("select 1 from app_push_cards where pending=1").get()).toBeNull();
  const changes = () => f.db.sqlite.query<{ count: number }, []>("select total_changes() as count").get()!.count;
  const before = changes();
  for (let tick=0;tick<6;tick++) {
    listener(readPage,{changed:false,heartbeat:true});
    await Bun.sleep(0);
    expect(changes()).toBe(before);
  }
  // Even a TTL refresh with a new page object must not rewrite identical cards.
  page = {...page,items:[...page.items]};
  listener(readPage,{changed:false,heartbeat:true}); await Bun.sleep(0);
  expect(changes()).toBe(before);
  listener(readPage,{changed:true,heartbeat:false}); await Bun.sleep(0);
  expect(changes()).toBe(before);
  expect(calls).toBe(1);
});

test("foreground during offline grace suppresses push; absent cards clear pending", async () => {
  const f = await setup();
  writeUserSchedule(f.db,{off_duty:{hold_notices:false}});
  const device = createDeviceToken(f.db,"test");
  f.db.sqlite.run("update app_devices set push_token='fake'");
  const request = new Request("http://hub.test", {headers:{authorization:`Bearer ${device.token}`}});
  const now = Date.now(); let calls=0;
  const sender={send:async()=>{calls++;return "OK" as const;}};
  markAppPresence(f.db,request,true,now);
  f.inboxProposal(); await flushAppPush(f.db,sender,new Date(now));
  markAppPresence(f.db,request,false,now+1000);
  markAppPresence(f.db,request,true,now+30_000);
  await flushAppPush(f.db,sender,new Date(now+61_000)); expect(calls).toBe(0);
  await flushAppPush(f.db,sender,new Date(now+61_000),{contract:"app.v1",status:{waiting:0,running:0},items:[]});
  expect(f.db.sqlite.query("select pending,kind from app_push_cards").get()).toEqual({pending:0,kind:"absent"});
});

test("desktop session question bypasses quiet hours without becoming urgent; plain completion does not push", async () => {
  const f=await setup(); createDeviceToken(f.db,"test");
  f.db.sqlite.run("update app_devices set push_token='fake'");
  writeUserSchedule(f.db,{workdays:[],off_duty:{hold_notices:true}});
  f.inboxProposal(); const page=projectAppFeed(f.db).page;
  const doneCard=await Bun.file(new URL("../../../../mobile/contract/fixtures/agent_session_card.json", import.meta.url)).json() as AppCard;
  const askCard=await Bun.file(new URL("../../../../mobile/contract/fixtures/agent_session_question_card.json", import.meta.url)).json() as AppCard;
  page.items.push({type:"card",id:doneCard.id,at:doneCard.updated_at,card:doneCard});
  page.items.push({type:"card",id:askCard.id,at:askCard.updated_at,card:askCard});
  const sent:string[]=[];
  await flushAppPush(f.db,{send:async(_,id)=>{sent.push(id);return "OK";}},new Date(),page);
  expect(sent).toEqual([askCard.id]);
  expect(f.db.sqlite.query("select urgent from app_push_cards where id=?").get(askCard.id)).toEqual({urgent:0});
  expect(f.db.sqlite.query("select pending from app_push_cards where id=?").get(doneCard.id)).toEqual({pending:0});
  expect(f.db.sqlite.query("select pending from app_push_cards where id<>? and kind='decide'").get(askCard.id)).toEqual({pending:1});
});

test("push test requires this paired app device, records audit and safe health for every FCM outcome", async () => {
  const f=await setup(), phone=createDeviceToken(f.db,"phone"), other=createDeviceToken(f.db,"other"), hook=createDeviceToken(f.db,"hook","agent_report");
  expect((await f.call('/api/app/push-test',{method:'POST',json:{}})).status).toBe(401);
  expect((await f.call('/api/app/push-test',{method:'POST',headers:{authorization:`Bearer ${hook.token}`},json:{}})).status).not.toBe(200);
  const router=createRouter(); let outcome:PushResult="OK";
  const sent:string[]=[];
  registerAppPushRoutes(router,f.db,(db,id)=>testAppPush(db,id,{send:async(token)=>{sent.push(token);return outcome;}}));
  for (const result of ["OK","AUTH_ERROR","UNAVAILABLE","UNREGISTERED","INVALID_ARGUMENT","UNKNOWN"] as const) {
    outcome=result;
    f.db.sqlite.run("update app_devices set push_token=? where id=?",["phone-token",phone.device.id]);
    f.db.sqlite.run("update app_devices set push_token=? where id=?",["other-token",other.device.id]);
    const response=await router.handle(new Request("http://hub.test/api/app/push-test",{method:"POST",headers:{authorization:`Bearer ${phone.token}`}}));
    expect(response.status).toBe(200); expect(await response.json()).toEqual({result});
    expect(f.db.sqlite.query("select result,device_id,card_id from app_push_audit order by id desc limit 1").get()).toEqual({result,device_id:phone.device.id,card_id:"push-test"});
    expect(appPushHealth(f.db).status).toBe(result==="OK"?"ready":result==="AUTH_ERROR"?"auth_error":"delivery_error");
  }
  expect(sent).toEqual(Array(6).fill("phone-token"));
  expect(JSON.stringify(f.db.sqlite.query("select * from app_push_audit").all())).not.toContain("phone-token");
  f.db.sqlite.run("update app_devices set push_token='' where id=?",[phone.device.id]);
  expect(await testAppPush(f.db,phone.device.id,{send:async()=>"OK"})).toEqual({result:"UNREGISTERED"});
  await f.call(`/api/auth/devices/${phone.device.id}`,{method:'DELETE'});
  expect((await router.handle(new Request("http://hub.test/api/app/push-test",{method:"POST",headers:{authorization:`Bearer ${phone.token}`}}))).status).toBe(401);
});

test("unconfigured push self-test has its own result, audit and health rather than an auth failure", async () => {
  const f=await setup(), phone=createDeviceToken(f.db,"phone");
  f.db.sqlite.run("update app_devices set push_token='fake' where id=?",[phone.device.id]);
  await testAppPush(f.db,phone.device.id,{send:async()=>"AUTH_ERROR"});
  expect(appPushHealth(f.db).status).toBe("auth_error");
  for (const token of ["fake", ""]) {
    f.db.sqlite.run("update app_devices set push_token=? where id=?",[token,phone.device.id]);
    const response=await f.call('/api/app/push-test',{method:'POST',headers:{authorization:`Bearer ${phone.token}`},json:{}});
    expect(response.status).toBe(200);
    expect(response.body).toEqual({result:"NOT_CONFIGURED"});
    expect(appPushHealth(f.db)).toEqual({status:"not_configured",last_failure_at:null,next_attempt_at:null});
    expect(f.db.sqlite.query("select result from app_push_audit order by id desc limit 1").get()).toEqual({result:"NOT_CONFIGURED"});
  }
});

test("retry only the failed device; unknown outcomes are never retried", async () => {
  const f=await setup(), one=createDeviceToken(f.db,"one"), two=createDeviceToken(f.db,"two");
  writeUserSchedule(f.db,{off_duty:{hold_notices:false}});
  for (const [id,token] of [[one.device.id,"one"],[two.device.id,"two"]]) f.db.sqlite.run("update app_devices set push_token=? where id=?",[token!,id!]);
  f.inboxProposal(); const now=new Date(); let retry=false;
  const tokens:string[]=[];
  const sender={send:async(token:string):Promise<PushResult>=>{tokens.push(token);return token==="one"?"OK":retry?"UNKNOWN":"UNAVAILABLE";}};
  await flushAppPush(f.db,sender,now);
  retry=true;
  await flushAppPush(f.db,sender,new Date(+now+61_000));
  await flushAppPush(f.db,sender,new Date(+now+122_000));
  expect(tokens).toEqual(["one","two","two"]);
  expect(f.db.sqlite.query("select pending from app_push_cards where kind='decide'").get()).toEqual({pending:0});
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
