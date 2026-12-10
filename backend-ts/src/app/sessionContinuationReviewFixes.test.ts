import { expect, test } from "bun:test";
import { mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { useTempDirs, useTestDatabase } from "../testing/harness.ts";
import { createDeviceToken } from "../http/app/deviceTokens.ts";
import { readLocalSettingsSync } from "../config/localSettings.ts";
import { recordAgentSessionReport } from "./externalAgentSessions.ts";
import { continuationBackoff, resolveLocalContinuationPath, SessionContinuations } from "./sessionContinuations.ts";
import { NativeSessionContinuationExecutor } from "./sessionContinuationExecutor.ts";
import { EventBus } from "../events/bus.ts";
import type { ContinuationCapability } from "./sessionContinuationTypes.ts";

const directory = useTempDirs("continuation-review-");
const database = useTestDatabase("continuation-review-db-");
async function until(check: () => boolean) { for (let i=0; i<100 && !check(); i++) await Bun.sleep(5); expect(check()).toBe(true); }

test("local HOME includes unregistered projects, explicit roots narrow it; root/outside/symlink escapes refused", async () => {
  const home=await directory(), outside=await directory(), project=join(home,"Documents","Codex","today");
  await mkdir(project,{recursive:true}); await symlink(outside,join(home,"escape"));
  expect(await resolveLocalContinuationPath(project,undefined,[],home)).toBe(await realpath(project));
  expect(await resolveLocalContinuationPath(project,[join(home,"Documents")],[],home)).toBe(await realpath(project));
  for (const path of ["/",outside,join(home,"escape")]) await expect(resolveLocalContinuationPath(path,undefined,[outside],home)).rejects.toThrow("HOME");
  await expect(resolveLocalContinuationPath(project,[],[],home)).rejects.toThrow("允许范围");
  await writeFile(join(home,"runner-settings.local.json"),JSON.stringify({runner:{sessionContinuationRoots:[project]}}));
  expect(readLocalSettingsSync(home).runner?.sessionContinuationRoots).toEqual([project]);
});

test("Codex busy admission returns waiting reason and uses exponential inspect backoff before one send",async()=>{
  const db=await database(),cwd=await directory(),id=crypto.randomUUID(),key=`codex:${id}`;
  const device=createDeviceToken(db,"local","agent_report",`session-hook:local:${crypto.randomUUID()}`);
  recordAgentSessionReport(db,device.device.id,{agent:"codex",session_id:id,cwd,event:"stop",text:"old",at:new Date().toISOString()});
  const delays:number[]=[];let sends=0;
  const service=new SessionContinuations({database:db,bus:new EventBus(),sleep:async ms=>{delays.push(ms);},local:{
    inspect:async()=>({can_reply:true,delivery:"resume",busy:delays.length<4}),
    send:async input=>{sends++;return{message_id:input.message_id,status:"completed",text:"new"};}
  }});
  const receipt=await service.send(key,"queued","codex-busy-1");
  expect(receipt).toMatchObject({status:"sending",reason:"电脑上正在运行，结束后自动发送"});
  await until(()=>sends===1);
  expect(delays).toEqual([3000,6000,12000,15000]);
  expect([0,1,2,3,10].map(continuationBackoff)).toEqual([3000,6000,12000,15000,15000]);
});

test("pre-input capability/owner/timeout errors preserve causes; only possible input uses unknown delivery",async()=>{
  for(const mode of ["capability","owner","timeout","unknown"] as const){
    const db=await database(),cwd=await directory(),id=crypto.randomUUID(),key=`codex:${id}`;
    const device=createDeviceToken(db,"local","agent_report",`session-hook:local:${crypto.randomUUID()}`);
    recordAgentSessionReport(db,device.device.id,{agent:"codex",session_id:id,cwd,event:"stop",text:"old",at:new Date().toISOString()});
    let inspect=0,sends=0;
    const service=new SessionContinuations({database:db,bus:new EventBus(),pollMs:1,waitTimeoutMs:5,local:{
      inspect:async()=>{
        inspect++;
        if(inspect>1 && mode==="capability") return{can_reply:false,reason:"该目录不在节点允许范围，可在节点配置 allowed roots"} as ContinuationCapability;
        if(inspect>1 && mode==="owner") db.sqlite.run("update external_agent_sessions set cwd='/changed' where id=?",[key]);
        return{can_reply:true,delivery:"resume",busy:mode==="owner"||mode==="timeout"};
      },
      send:async()=>{sends++;throw new Error("socket reset after write");}
    }});
    await service.send(key,"test",`message-${mode}`);
    await until(()=>service.messages(key).at(-1)?.status==="failed");
    const reason=service.messages(key).at(-1)?.reason;
    if(mode==="capability") expect(reason).toContain("allowed roots");
    if(mode==="owner") expect(reason).toContain("归属已变化");
    if(mode==="timeout") expect(reason).toContain("等待电脑空闲超时");
    if(mode==="unknown") expect(reason).toContain("未确认送达");
    expect(sends).toBe(mode==="unknown"?1:0);
  }
});

test("node cwd denial is explicit, and busy recheck never consumes the message id",async()=>{
  const cwd=await directory(),stateDir=await directory(),id=crypto.randomUUID();
  const denied=new NativeSessionContinuationExecutor({providers:()=>({}),stateDir,resolveAllowedPath:async()=>{throw new Error("outside");},pathFailureReason:"该目录不在节点允许范围（节点用户的主目录或节点配置的 allowed roots）"});
  const input={agent:"codex" as const,session_id:id,cwd,message_id:crypto.randomUUID(),text:"hello"};
  expect((await denied.inspect(input)).reason).toContain("allowed roots");
  const result=await denied.send(input,()=>{});
  expect(result.reason).toContain("allowed roots");
  expect(result.reason).not.toContain("未确认");
  let busy=true,sends=0;
  const executor=new NativeSessionContinuationExecutor({stateDir:join(stateDir,"busy"),resolveAllowedPath:realpath,verifyCodex:async()=>busy,startDesktop:async()=>null,providers:()=>({codex:{id:"codex",capabilities:[],readSession:async()=>({cwd}),sendSessionMessage:async()=>{sends++;return {turn_id:"t"};}} as any})});
  expect((await executor.send(input,()=>{})).status).toBe("sending");
  expect(sends).toBe(0);
  busy=false;
  expect((await executor.send(input,()=>{})).status).toBe("running");
  expect(sends).toBe(1);
});

test("an in-progress admission receipt is not mistaken for a busy-before-input retry",async()=>{
  const db=await database(),cwd=await directory(),id=crypto.randomUUID(),key=`codex:${id}`;
  const device=createDeviceToken(db,"local","agent_report",`session-hook:local:${crypto.randomUUID()}`);
  recordAgentSessionReport(db,device.device.id,{agent:"codex",session_id:id,cwd,event:"stop",text:"old",at:new Date().toISOString()});
  let sends=0;
  const service=new SessionContinuations({database:db,bus:new EventBus(),sleep:async()=>{throw new Error("must not retry admitted input");},local:{
    inspect:async()=>({can_reply:true,delivery:"resume"}),
    send:async input=>{sends++;return{message_id:input.message_id,status:"sending"};}
  }});
  await service.send(key,"in progress","progress-message-1");
  await until(()=>sends===1);
  await Bun.sleep(10);
  expect(service.messages(key).at(-1)?.status).toBe("sending");
  expect(sends).toBe(1);
});

test("an inspect response after the wait deadline cannot start input",async()=>{
  const db=await database(),cwd=await directory(),id=crypto.randomUUID(),key=`codex:${id}`;
  const device=createDeviceToken(db,"local","agent_report",`session-hook:local:${crypto.randomUUID()}`);
  recordAgentSessionReport(db,device.device.id,{agent:"codex",session_id:id,cwd,event:"stop",text:"old",at:new Date().toISOString()});
  let inspected=0,sends=0;
  const service=new SessionContinuations({database:db,bus:new EventBus(),waitTimeoutMs:5,local:{
    inspect:async()=>{if(++inspected>1) await Bun.sleep(10);return{can_reply:true,delivery:"resume",busy:inspected===1};},
    send:async()=>{sends++;throw new Error("must not send after deadline");}
  }});
  await service.send(key,"late","late-message-1");
  await until(()=>service.messages(key).at(-1)?.status==="failed");
  expect(service.messages(key).at(-1)?.reason).toContain("超时");
  expect(sends).toBe(0);
});

test("Claude terminal command/control text is rejected before admission with its real cause",async()=>{
  const db=await database(),cwd=await directory(),id=crypto.randomUUID();
  const device=createDeviceToken(db,"local","agent_report",`session-hook:local:${crypto.randomUUID()}`);
  recordAgentSessionReport(db,device.device.id,{agent:"claude",session_id:id,cwd,event:"stop",text:"old",at:new Date().toISOString()});
  const service=new SessionContinuations({database:db,bus:new EventBus()});
  for(const text of ["/exit","text\u001b[5~"]) await expect(service.send(`claude:${id}`,text,"invalid-message-1")).rejects.toThrow("斜杠命令");
  expect(service.messages(`claude:${id}`)).toHaveLength(0);
});

test("unchanged continuation status polls cause no writes or feed invalidations",async()=>{
  const db=await database(),cwd=await directory(),id=crypto.randomUUID(),key=`codex:${id}`;
  const device=createDeviceToken(db,"local","agent_report",`session-hook:local:${crypto.randomUUID()}`);
  recordAgentSessionReport(db,device.device.id,{agent:"codex",session_id:id,cwd,event:"stop",text:"old",at:new Date().toISOString()});
  const bus=new EventBus();let changed=0;
  bus.observe(event=>{if(event.type==="app.feed_changed")changed++;});
  const service=new SessionContinuations({database:db,bus,local:{
    inspect:async()=>({can_reply:true,delivery:"resume"}),
    send:async input=>({message_id:input.message_id,status:"running"}),
    status:async messageId=>({message_id:messageId,status:"running"})
  }});
  await service.send(key,"quiet status","quiet-message-1");
  await until(()=>service.messages(key).at(-1)?.status==="running");
  const writes=()=>db.sqlite.query<{n:number},[]>("select total_changes() as n").get()!.n;
  const before=writes(),events=changed;
  for(let i=0;i<3;i++)await service.refresh(key);
  expect(writes()).toBe(before);expect(changed).toBe(events);
});
