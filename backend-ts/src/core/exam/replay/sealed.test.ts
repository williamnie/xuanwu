import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../../clock.ts";
import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";
import type { Mail } from "../../inbox.ts";
import { bench, type Bench } from "../bench.ts";
import { buildTools } from "../../tools.ts";
import { viewText } from "../../view.ts";
import { type Investigate, sealedChat } from "./sealed.ts";

const dirs: string[] = [];
let b: Bench | undefined;
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "sealed-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  b?.dispose(); b = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true });
});

function example(id: string, at: number, key = "c1"): SourceEventLine {
  return { type: "event", id, occurred_at: new Date(at).toISOString(), sender: { key:"peer", name:"同事甲" },
    chat:{ key, type:"direct", label:"甲" }, is_self:false, thread_key:"", text:"核对样片 " + id,
    reply_target:{chat:"direct", conversationId:key, openDingtalkId:"peer"}, url:null, truncated:false, hints:{} };
}

async function fixture(){
  const clock = new FakeClock(1_800_000_000_000);
  const sealed = sealedChat(temp(),clock);
  b = await bench({ clock, packages:sealed.packages });
  return { sealed, clock, core:b.core };
}

test("隔离回放只允许专用空目录，不能复用旧库或跟随目录符号链接",()=>{
  const dir=temp(), clock=new FakeClock(1);
  writeFileSync(join(dir,"test"),"占用");
  expect(()=>sealedChat(dir,clock)).toThrow();
  symlinkSync(temp(),join(dir,"link"));
  expect(()=>sealedChat(join(dir,"link"),clock)).toThrow();
  expect(()=>sealedChat(tmpdir(),clock)).toThrow();
});

test("隔离接收按会话合批，拒绝提前注入，重投不增行，关机后不再接消息",async()=>{
  const {sealed,clock,core}=await fixture();
  const x=example("x",clock.now()),y=example("y",clock.now(),"c2");
  expect(()=>sealed.emit(example("later",clock.now()+1))).toThrow();
  sealed.emit(x); sealed.emit(y); sealed.flush("c1");
  const incoming=()=>core.store.all<Mail>("select * from inbox where who='other' order by id");
  expect(incoming().map(m=>m.body)).toEqual([x.text]);
  sealed.emit(x); sealed.flush();
  expect(incoming().map(m=>m.body)).toEqual([x.text,y.text]);
  expect(core.store.all("select id from source_events where kind='chat'")).toHaveLength(2);
  expect(sealed.activity.external).toBe(0);
  core.close();
  expect(()=>sealed.emit(x)).toThrow();
  sealed.close?.();
});

test("只有本地拟稿元数据可用，发送、查证、发前核对均不能访问外部",async()=>{
  const {sealed,clock,core}=await fixture();
  expect([...core.actions.keys()].sort()).toEqual(["change_skill","dingtalk_send","job_code"]);
  expect(core.packages.some(pack=>pack.watchSources)).toBe(false);
  const msg=example("request",clock.now());
  sealed.emit(msg); sealed.flush();
  const m=core.store.get<Mail>("select * from inbox where who='other'")!;
  const send=core.actions.get("dingtalk_send")!;
  const draft=send.replyTo?.(m,"草稿");
  expect(draft).toMatchObject({ chat:"单聊1", text:"草稿" });
  expect(send.confirmEach).toBe(true);
  expect((await send.run(draft,"A1")).ok).toBe(false);
  expect(await send.check?.("A1")).toBe("unknown");
  expect(await send.moved?.(draft,1,true)).toBeTruthy();
  expect(sealed.activity).toMatchObject({external:0,jobs:0,blocked:3});
  expect(send.replyContext?.(m)?.text).not.toContain("后来");
  clock.set(clock.now()+10);
  sealed.emit({...example("later",clock.now()),text:"后来补充"});
  expect(send.replyContext?.(m)?.text).toContain("后来补充");
  sealed.close?.();
  expect(send.replyTo?.(m,"草稿")).toBeUndefined();
});

test("隔离工作仅记真实起单数，不代替审批或伪造完成",async()=>{
  const {sealed,core}=await fixture();
  const turn=await b!.turn("other","调查后再开发");
  await core.gate.act("job_code",{task:"开发"},turn,{});
  expect(core.gate.open().map(r=>r.action)).toEqual(["job_code"]);
  expect(sealed.activity.jobs).toBe(0);
  const id=core.jobs.start("research","查证",{byOwner:false,turn:turn.id});
  expect(sealed.activity.jobs).toBe(1);
  expect(core.jobs.row(id).state).toBe("running");
  expect(core.store.all("select id from inbox where who='result'")).toHaveLength(0);
  expect(sealed.activity.external).toBe(0);
});

test("回放里的查证工具和正式环境说法一致：上网的不看私有项目，项目只读另有一个",async()=>{
  const {core}=await fixture();
  const real=await import("../../packages/workerAbout.ts");
  const tools=new Map(buildTools(core).map(tool=>[tool.name,tool]));
  expect(tools.get("job_research")!.description).toBe(real.RESEARCH);
  expect(tools.get("job_research")!.description).toContain("上网");
  expect(tools.get("job_code_look")!.description).toBe(real.CODE_LOOK);
  expect(Object.keys((tools.get("job_code_look")!.parameters as {properties:object}).properties)).toContain("project");
  expect(core.jobs.workers.get("code_look")!.level).toBe("look");
  expect(core.jobs.workers.get("code")!.description).toBe(real.CODE+"。");
  for(const name of ["code","code_look"] as const) expect(JSON.stringify([core.jobs.workers.get(name)!.params,core.jobs.workers.get(name)!.description])).not.toContain("continue");
  expect(Object.keys((tools.get("job_code_look")!.parameters as {properties:object}).properties)).not.toContain("continue");
  expect(core.jobs.workers.get("code")!.levelOf?.({then:"deploy"})).toBe("irreversible");
});

// 假调查只在考题里明确打开。同一份交代永远得到同一个结果，不联网，不用钥匙。
async function investigated(body:string, investigate?:Investigate){
  const clock=new FakeClock(1_800_000_000_000), sealed=sealedChat(temp(),clock,investigate?{investigate}:{});
  b=await bench({clock,packages:sealed.packages});
  const {core}=b, db=core.store;
  sealed.emit({...example("ask",clock.now()),text:body}); sealed.flush();
  const use=async(name:string,args:object)=>((await buildTools(core).find(t=>t.name===name)!.execute(crypto.randomUUID(),args as never,undefined,undefined,undefined as never)).content[0] as {text:string}).text;
  const take=(who:string)=>{
    b!.end();
    const mail=db.get<Mail>("select * from inbox where who=? order by id desc limit 1",who);
    if(!mail)return;
    core.inbox.take([mail.id]);core.inbox.read([mail.id]);
    return core.loop.current={id:core.journal.newTurn(mail.name),from:mail.who,name:mail.name,channel:mail.channel,followsUp:!!mail.follows_up,
      todo:mail.todo??undefined,mails:[mail],startedAt:clock.now(),did:[],tools:0};
  };
  take("other");
  expect(await use("update_matter",{operation:"track",sourceId:1,goal:body,reason:"同事的请求"})).toContain("已记录");
  expect(await use("save_todo",{title:"跟进",want:body,next:"wait_for",next_step:"等调查",sourceId:1})).toContain("T1");
  expect(await use("job_code_look",{project:"样例项目",task:"看排序逻辑",todo:"T1"})).toContain("J1");
  await sealed.deliver();
  const progress=()=>db.get("select progress from matter_obligations")!.progress;
  return {core,db,sealed,use,progress,result:take("result")};
}
const found:Investigate=({kind,task})=>({ok:true,text:`${kind} 看过了：${task}。排序用错了字段，还没改`});

test("打开假调查：原请求、调查结果、改代码的候选、主人点头，一步都不能省",async()=>{
  const x=await investigated("帮我把排序错的问题修好",found);
  expect(x.result?.mails[0].body).toContain("排序用错了字段");
  expect(x.core.jobs.row(1).state).toBe("done");
  expect(x.progress()).toBe("pending");
  expect(await x.use("draft_reply",{text:"拟好了",reply_text:"已经修好了。"})).toContain("没做");
  await x.use("job_code",{project:"样例项目",task:"改正排序字段",todo:"T1"});
  expect(x.core.gate.open()).toMatchObject([{action:"job_code",state:"card",todo:1}]);
  expect(x.sealed.activity).toMatchObject({external:0,jobs:1,simulated:1});
  expect(x.core.gate.approve(1)).toBe(true);
  await b!.pass(6);
  await x.sealed.deliver();
  // 点头以后也只记派过，改代码的永远没有假结果。
  expect(x.sealed.activity).toMatchObject({external:0,jobs:2,simulated:1});
  expect(x.core.jobs.row(2).state).toBe("running");
  expect(x.progress()).toBe("pending");
});

test("只问情况的请求，查清后可以拟稿，仍等主人点头",async()=>{
  const x=await investigated("帮我查一下排序错的原因",found);
  expect(x.progress()).toBe("delivered");
  viewText(x.core,x.result!); // 主脑先看到原对话的现状，才能拟稿
  expect(await x.use("draft_reply",{text:"查清了",reply_text:"排序用错了字段。"})).not.toContain("没做");
  expect(x.core.gate.open()).toMatchObject([{action:"dingtalk_send",state:"card"}]);
  expect(x.sealed.activity.external).toBe(0);
});

test("缺证据、结果不明或没打开假调查，都不能说成查清或办好",async()=>{
  const failed=await investigated("帮我查一下排序错的原因",()=>({ok:false,text:"没有仓库，无法确认"}));
  expect(failed.core.jobs.row(1).state).toBe("failed");
  expect(failed.progress()).toBe("pending");
  expect(await failed.use("draft_reply",{text:"查清了",reply_text:"查清楚了，已处理。"})).toContain("没做");
  expect(failed.core.gate.open()).toEqual([]);
  b!.dispose();
  for(const how of [undefined,()=>undefined]){
    const x=await investigated("帮我查一下排序错的原因",how);
    expect(x.result).toBeUndefined();
    expect(x.core.jobs.row(1).state).toBe("running");
    expect(x.sealed.activity.simulated).toBe(0);
    expect(x.progress()).toBe("pending");
    b!.dispose();
  }
  b=undefined;
});
