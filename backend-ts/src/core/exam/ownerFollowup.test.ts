import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "./bench.ts";
import { buildTools } from "../tools.ts";
import type { ChatFact } from "../matters/contracts.ts";
import { recordFacts } from "../matters/store.ts";
import { evidence } from "../matters/sources.ts";

let b: Bench;
afterEach(() => b?.dispose());

async function setup(group = false) {
  b = await bench();
  const text = new Map<string, string>(), { core } = b, db = core.store;
  core.plug({ id: "paper", actions: [], matterText: (_s,_a,n) => text.get(n), matterAudience: () => group ? "group" : "direct" });
  const send = async (body: string, mine: boolean, patch: Partial<ChatFact> = {}) => {
    b.clock.set(b.clock.now()+1000);
    const t = await b.turn(mine ? "feed" : "other",body), m = t.mails[0], at = b.clock.now();
    const f: ChatFact = { v:1,source:"paper",accountKey:"a",kind:"chat",nativeId:String(m.id),revision:"1",chatKey:"C",
      actorKey:mine?"me":"u",recipientKey:mine?"u":"me",origin:mine?"owner":"other",direction:mine?"outgoing":"incoming",
      text:body,occurredAt:at,receivedAt:at,ref:"paper:"+m.id,...patch };
    text.set(f.nativeId,body);
    const [id] = recordFacts(db,[f],{inboxIds:[m.id]});
    return { id, f, t };
  };
  const run = async (name: string,args:object) => {
    const got = await buildTools(core).find(t=>t.name===name)!.execute(crypto.randomUUID(),args as never,undefined,undefined,undefined as never);
    return (got.content[0] as { text: string }).text;
  };
  const track = (sourceId: number, goal: string, extra={}) => run("update_matter",{operation:"track",sourceId,goal,reason:"分拣",...extra});
  const save = (sourceId: number,title: string) => run("save_todo",{sourceId,title,want:title,next:"do_now",next_step:"核查问题"});
  const check = async (sourceId: number,goal: string,id: number) => {
    expect(await track(sourceId,goal)).toContain("已记录");
    expect(await save(sourceId,goal)).toContain("T"+id);
    expect(await run("job_research",{task:goal,todo:"T"+id})).toContain("J"+id);
  };
  const progress = () => db.all("select progress from matter_obligations order by rowid").map(r=>r.progress);
  return {core,db,send,track,save,check,run,progress};
}

test("私聊已有调查，主人紧接着答应稍后看，原责任仅标应答，重复存待办和派工不能加单",async()=>{
  const x = await setup(), ask = await x.send("版本号与设备不一致",false);
  await x.check(ask.id,"核查设备版本",1);
  const mine = await x.send("我看看",true);
  const before = x.db.get("select * from todos where id=1");
  expect(await x.track(mine.id,"检查实际版本号")).toContain("T1");
  expect(await x.save(mine.id,"另一个标题")).toContain("T1");
  expect(await x.run("job_research",{task:"再核查一次",todo:"T1"})).toContain("没做");
  expect(await x.run("job_code",{task:"直接重写",todo:"T1"})).toContain("没做");
  expect(x.core.gate.open()).toHaveLength(0);
  expect(x.db.all("select * from todos")).toEqual([before]);
  expect(x.db.all("select * from jobs")).toHaveLength(1);
  expect(x.progress()).toEqual(["responded"]);
  expect(x.db.all("select state from matters")).toEqual([{state:"open"}]);
  expect(await x.track(mine.id,"稍后继续调查")).toContain("T1");
  expect(await x.save(mine.id,"重新归纳")).toContain("T1");
  expect(x.db.all("select * from matter_events where source_id=?",mine.id)).toHaveLength(1);
});

test("群里引用同一人中间的补充，只复用第二项，不覆盖第一项",async()=>{
  const x=await setup(true), ask=await x.send("制作时无法分享。导出后声音中断。",false);
  await x.check(ask.id,"核查制作时没有分享入口",1);
  await x.check(ask.id,"核查导出声音丢失",2);
  const detail=await x.send("声音播放一下就断",false,{replyTo:evidence(ask.f)});
  const mine=await x.send("@同事 我一会看看哈",true,{replyTo:evidence(detail.f)});
  expect(await x.track(mine.id,"稍后看声音中断")).toContain("T2");
  expect(await x.save(mine.id,"补查声音")).toContain("T2");
  expect(x.progress()).toEqual(["pending","responded"]);
  expect(x.db.all("select * from todos")).toHaveLength(2);
});

test("两项都可能时给出原件与候选，不凭时间选一项，也不悄悄新建或禁止独立工作",async()=>{
  const x=await setup(true), ask=await x.send("检查菜单。检查列表。",false);
  await x.check(ask.id,"核查菜单",1); await x.check(ask.id,"核查列表",2);
  const mine=await x.send("@同事 我来检查",true,{replyTo:evidence(ask.f)});
  const out=await x.track(mine.id,"我稍后核实");
  expect(out).toContain("没做");expect(out).toContain("核查菜单");expect(out).toContain("核查列表");
  expect(out).toContain("E"+ask.id);
  expect(await x.save(mine.id,"先记到待办")).toContain("没做");
  expect(x.progress()).toEqual(["pending","pending"]);
  expect(await x.track(mine.id,"核对第三方新要求",{independent:true})).toContain("已记录");
  expect(await x.save(mine.id,"新要求")).toContain("T3");
});

for(const [body,extra,opts] of [
  ["我看看",{recipientKey:null},{}],["我看看",{recipientKey:"other"},{}],
  ["我看看",{accountKey:"other"},{}],["我看看",{chatKey:"else"},{}],
  ["我看看另外一个分支",{},{}],["我看看",{}, {environment:"prod"}],
  ["我来检查另一个项目",{},{}],["我看看",{}, {project:"other"}],
] as const) test("不同对象或新范围不自动复用 "+JSON.stringify([body,extra,opts]),async()=>{
  const x=await setup(), ask=await x.send("版本异常",false);
  await x.check(ask.id,"核查设备版本",1);
  const mine=await x.send(body,true,extra);
  expect(await x.track(mine.id,"检查新范围",opts)).not.toContain("没做");
  expect(await x.save(mine.id,"新范围")).toContain("T2");
  expect(x.progress()[0]).toBe("pending");
});

test("私聊刚转了话题且没有引用，不拿旧调查套到新的答复",async()=>{
  const x=await setup(), ask=await x.send("菜单打不开",false);
  await x.check(ask.id,"核查菜单",1);
  await x.send("另一台手机无法同步",false);
  const mine=await x.send("我来检查",true);
  expect(await x.track(mine.id,"核查另一台手机")).toContain("已记录");
  expect(await x.save(mine.id,"核对同步")).toContain("T2");
  expect(x.progress()[0]).toBe("pending");
});
