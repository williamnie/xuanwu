import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../../clock.ts";
import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";
import type { Mail } from "../../inbox.ts";
import { bench, type Bench } from "../bench.ts";
import { sealedChat } from "./sealed.ts";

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
