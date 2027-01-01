import {afterEach, expect, test} from "bun:test";
import {bench,type Bench} from "../../exam/bench.ts";
import {recordFacts} from "../../matters/store.ts";
import type {ChatFact} from "../../matters/contracts.ts";
import type {Mail} from "../../inbox.ts";
import type {Turn} from "../../turn.ts";
import {scanCommitments} from "../commitments/index.ts";
import {mixedRisk,finishMixedRisks,mixedRiskContext,mixedRiskTool} from "./mixedRisk.ts";

let b:Bench;
afterEach(()=>b?.dispose());
for(const [text,want] of [
  ["昨天这个点开始就没再动，今天还是原样","fault"],
  ["检索页面仍然失败，处理后再通知我","fault"],
  ["刚刚又试了两次，仍然打不开","fault"],
  ["上次说改完了，但页面今天还是报错","fault"],
  ["先切过去，测完等我通知再切回来","condition"],
  ["临时切换测试环境给我用，结束后我会告诉你恢复","condition"],
  ["用完我喊你再改回去","condition"],
  ["天气昨天很热，今天还是原样",undefined],
  ["昨天碰到一个失败的问题，已经修复了",undefined],
  ["分享一个‘超时失败’的文档",undefined],
  ["我今天还是在家，先开会吧",undefined],
  ["现在已正常，不用处理了",undefined],
  ["切换主题和按钮颜色",undefined],
  ["通知界面改回之前的样式",undefined],
  ["不用切回，已经解决",undefined],
  ["收到\n> 引用 同事：页面还是失败",undefined],
] as const)test("只识别仍未恢复或明确有条件的线索 "+text,()=>expect(mixedRisk(text)).toBe(want));

async function setup(){
  b=await bench();
  const {core}=b,db=core.store,words=new Map<string,string>();
  let audience:"direct"|"group"|"addressed"="direct";
  const pack=()=>({id:"sample",actions:[],matterText:(_s:string,_a:string,id:string)=>words.get(id),matterAudience:()=>audience});
  core.plug(pack());b.swap({packages:[pack()]});
  const turn=await b.turn("other","这边目前还没进展");
  const m=turn.mails[0];
  db.run("update inbox set sender='sample:peer',route='wake' where id=?",m.id);
  m.sender="sample:peer";m.route="wake";
  let seq=0;
  function add(text:string,origin:"owner"|"other"="other",extra:Partial<ChatFact>={}){
    const id=String(++seq);words.set(id,text);
    const f:ChatFact={v:1,kind:"chat",nativeId:id,revision:"1",source:"sample",ref:id,chatKey:"room",accountKey:"me",text,
      direction:origin==="other"?"incoming":"outgoing",origin,actorKey:origin==="other"?"peer":"self",
      recipientKey:origin==="other"?"me":"peer",occurredAt:b.clock.now()+seq,receivedAt:b.clock.now(),...extra};
    return recordFacts(db,[f],{inboxIds:[m.id]})[0];
  }
  const finish=(t=turn)=>{db.tx(()=>{core.inbox.done(t.mails.map(x=>x.id));finishMixedRisks(core,t);});};
  const queued=()=>db.all<Mail>("select * from inbox where channel='原件复核'");
  const take=()=>{const [n]=queued();core.inbox.take([n.id]);core.inbox.read([n.id]);return {...turn,id:turn.id+1,from:"self",channel:n.channel,mails:[n]} as Turn};
  return {core,db,add,turn,finish,queued,take,words,group:()=>{audience="group"}};
}

test("主人同意开会不等于解决卡住。原件被误标略过也只合成一次内部核实，沉默后能继续复查",async()=>{
  const x=await setup();
  x.add("先修还是聊一下");
  x.add("先聊吧","owner");
  const a=x.add("昨天任务就没再动，今天还是一样");
  const z=x.add("重试后还是卡住");
  x.add("好，来吧","owner");
  x.db.run("update source_events set analysis='ignored'");
  x.finish();x.finish();
  expect(x.queued()).toHaveLength(1);
  const t=x.take(),context=mixedRiskContext(x.core,t);
  expect(context).toContain("E"+a);
  expect(context).toContain("E"+z);
  expect(context).toContain("重试后还是卡住");
  expect(context).not.toContain("先修还是聊一下");
  for(const name of ["job_code","job_research","send_message","tell_owner","save_todo","release_action","run_command","stop"])
    expect(mixedRiskTool(t,name,{})).toBeTruthy();
  expect(mixedRiskTool(t,"update_matter",{})).toBeTruthy();
  x.finish(t);x.finish(t);
  expect(x.db.all("select id from jobs")).toHaveLength(0);
  expect(x.db.all("select id from grants")).toHaveLength(0);
  expect(x.db.all("select id from todos")).toHaveLength(0);
  expect(x.db.all("select id from conversation")).toHaveLength(0);
  expect(x.queued()).toHaveLength(1);
  b.clock.set(b.clock.now()+3600000);scanCommitments(x.core);
  expect(x.db.get("select 1 from inbox where channel='承诺复查'")).toBeTruthy();
});

test("临时切换已做完，不等于等来的恢复条件，重启后有原件和唯读边界",async()=>{
  const x=await setup();
  const id=x.add("临时给我切到测试，测完等我通知再切回来");
  x.add("好了","owner");
  x.finish();
  const [m]=x.queued();
  expect(m).toBeTruthy();
  await b.reboot();
  const t={...x.turn,from:"self",channel:m.channel,mails:[m]} as Turn;
  expect(mixedRiskContext(b.core,t)).toContain("等待");
  expect(mixedRiskTool(t,"update_matter",{operation:"track",sourceId:id,reason:"等待告知",goal:"核对恢复条件",checkAt:"2027-03-10 10:00",waitingForPeer:true})).toBeUndefined();
  expect(mixedRiskTool(t,"update_matter",{operation:"notify",sourceId:id})).toBeTruthy();
  expect(mixedRiskTool(t,"update_matter",{operation:"track",sourceId:id,goal:"先做"})).toBeTruthy();
  expect(b.world.effects()).toEqual([]);
});
for(const mode of ["未点名","已恢复","明确撤销","失权","撤回","别的账号","原回合作废","委托补查中"]as const)
test("不把线索冒充新任务 "+mode,async()=>{
  const x=await setup();
  const id=x.add("任务重试后仍然报错","other",mode==="别的账号"?{actorKey:"someone"}:{});
  if(mode==="未点名")x.group();
  if(mode==="已恢复")x.add("已经恢复正常了");
  if(mode==="明确撤销")x.add("不用处理了");
  if(mode==="失权")x.words.clear();
  if(mode==="撤回")x.db.run("update source_events set unavailable='deleted' where id=?",id);
  if(mode==="原回合作废")x.turn.void="停了";
  if(mode==="委托补查中")x.db.run("insert into first_request_checks values(?,?,0,'retry')",id,x.turn.mails[0].id);
  x.finish();
  expect(x.queued()).toHaveLength(0);
});

async function invoke(c:ReturnType<typeof setup> extends Promise<infer T>?T:never,t:Turn,name:string,args:object) {
  const {buildTools}=await import("../../tools.ts");
  c.core.loop.current=t;
  const tool=buildTools(c.core).find(x=>x.name===name)!;
  const output=await tool.execute(crypto.randomUUID(),args as never,undefined,undefined,undefined as never);
  return (output.content[0] as {text:string}).text;
}

test("混批内部复核走真实工具时只记等待后续通知，不得提前切回，参数错误不吞线索",async()=>{
  const x=await setup();
  const id=x.add("我用完会通知你切回去");
  x.add("已经临时调好了","owner");
  x.finish();const t=x.take();
  const plan={operation:"track",sourceId:id,goal:"等对方通知后核实恢复",reason:"未收到新的指示",checkAt:"2027-03-10 10:00"};
  expect(await invoke(x,t,"update_matter",plan)).toContain("没做");
  expect(await invoke(x,t,"job_code",{task:"立即切回环境"})).toContain("没做");
  expect(await invoke(x,t,"update_matter",{...plan,waitingForPeer:true})).toContain("已记录");
  expect(x.db.get("select progress,responsible_key from matter_obligations")).toEqual({progress:"pending",responsible_key:"peer"});
  x.finish(t);
  expect(x.queued()).toHaveLength(1);
  expect(x.db.all("select * from grants")).toHaveLength(0);
  expect(x.db.all("select * from jobs")).toHaveLength(0);
  expect(x.db.all("select * from todos")).toHaveLength(0);
});

for(const change of ["已撤回","停权","已取消","全停"] as const)
test("后台核查中发生"+change+"，旧的原件不能继续写复查计划",async()=>{
  const x=await setup();
  const id=x.add("页面重试后仍然报错");
  x.finish();const t=x.take();
  if(change==="已撤回")x.db.run("update source_events set unavailable='deleted' where id=?",id);
  if(change==="停权")x.words.clear();
  if(change==="已取消")x.add("不用处理了");
  if(change==="全停")await x.core.pressStop("all");
  expect(await invoke(x,t,"update_matter",{operation:"track",sourceId:id,goal:"核对异常",reason:"继续核实",checkAt:"2027-03-10 10:00"})).toContain("没做");
  expect(x.db.all("select * from matters")).toHaveLength(0);
});

test("同时读到同人同一会话两封停滞反馈，合并为一次内部核对。不能被别的故障恢复说明抵销",async()=>{
  const x=await setup();
  const a=x.add("同步从早上就一直卡住");
  const z=x.add("同步失败，重试还是没动");
  x.add("另一个页面已经恢复正常");
  const id=x.core.inbox.put({who:"other",sender:"sample:peer",channel:x.turn.channel,name:x.turn.name,body:"同步重试还是没动"})!;
  const m=x.db.get<Mail>("select * from inbox where id=?",id)!;
  x.db.run("update source_inbox set inbox_id=? where source_id=?",id,z);
  x.core.inbox.take([id]);x.core.inbox.read([id]);
  x.turn.mails.push(m);
  x.finish();
  expect(x.queued()).toHaveLength(1);
  expect(x.db.all("select source_id from source_inbox where inbox_id=? order by source_id",x.queued()[0].id)).toEqual([{source_id:a},{source_id:z}]);
});

test("直接处理和未来核查不是一件事，已有责明确等待对方就不重复排查",async()=>{
  const x=await setup();
  const id=x.add("测完后我会通知你恢复");
  expect(await invoke(x,x.turn,"update_matter",{operation:"track",sourceId:id,goal:"等通知",reason:"等待对方",waitingForPeer:true,checkAt:"2027-03-10 10:00"})).toContain("已记录");
  x.finish();expect(x.queued()).toEqual([]);
});

test("已经核查过且确认无风险时不再复核；沉默或新一轮错误不能生成重复任务",async()=>{
  const x=await setup();
  x.add("导出从昨天一直卡在最后一步");
  x.finish();
  expect(x.queued()).toHaveLength(1);
  const t=x.take();
  x.add("刚刚已经恢复正常");
  expect(mixedRiskContext(x.core,t)).toContain("已处理");
  x.finish(t);x.finish(x.turn);
  expect(x.queued()).toHaveLength(1);
});

test("同一封里同事等通知、本人说好了，首轮误略过后由真实调度器补一次条件复核",async()=>{
  const {fauxBrain}=await import("../../exam/faux.ts");
  const {fauxAssistantMessage:say,fauxToolCall:call}=await import("@earendil-works/pi-ai");
  const {modelSorter}=await import("../../packages/sorter.ts");
  const sorting=await fauxBrain([say(JSON.stringify([{id:1,to:"keep",why:"本人已接手",work:[],answered:[[1,2]]}]))]);
  const cast=(args:object)=>say([call("update_matter",args as never)],{stopReason:"toolUse"});
  const f=await fauxBrain([
    cast({operation:"ignore",sourceId:1,reason:"只看到了本人的答复"}),say(""),
    ctx=>{
      expect(JSON.stringify(ctx.messages)).toContain("等待后续通知的条件");
      return cast({operation:"track",sourceId:1,reason:"尚未收到后续通知",goal:"等待对方通知恢复环境",waitingForPeer:true,checkAt:"2027-03-10 10:00"});
    }, say(""),
  ]);
  b=await bench({brain:f.brain,sorter:modelSorter(sorting.brain)});
  const {core}=b,db=core.store,at=b.clock.now();
  const request="请临时切到测试环境，测完后等我通知再调回去";
  core.plug({id:"sample",actions:[],matterText:(_s,_a,id)=>id==="1"?request:"好了",matterAudience:()=>"direct"});
  const fact=(mine:boolean):ChatFact=>({v:1,kind:"chat",source:"sample",nativeId:mine?"2":"1",revision:"1",accountKey:"org",
    chatKey:"single",actorKey:mine?"self":"p",recipientKey:mine?"p":"org",origin:mine?"owner":"other",direction:mine?"outgoing":"incoming",
    occurredAt:mine?at:at-10,receivedAt:at,ref:"sample",text:mine?"好了":request});
  const rows=[fact(false),fact(true)];
  recordFacts(db,rows);
  core.deliver({who:"other",sender:"sample:p",channel:"私聊",name:"甲",key:"sample:1",body:request,sourceRefs:rows});
  await core.idle();
  expect(f.left()).toBe(0);
  expect(db.all("select who,state from inbox order by id")).toEqual([{who:"other",state:"done"},{who:"self",state:"done"}]);
  expect(db.all("select responsible_key,progress from matter_obligations")).toEqual([{responsible_key:"p",progress:"pending"}]);
  expect(db.all("select id from grants union all select id from jobs union all select id from conversation")).toHaveLength(0);
});

for (const [reply,another,quoted,check] of [
  ["已经修好乙的文案",true,false,true],
  ["已经修复乙的文案",true,false,true],
  ["已经修复乙的文案",false,false,true],
  ["已经恢复正常",true,false,true],
  ["不用再处理乙的文案",true,false,true],
  ["已经恢复正常",true,true,false],
  ["已经恢复正常",false,false,false],
  ["已修复",false,false,false],
  ["已修复",true,false,true],
  ["已修复",true,true,false],
] as const)test("只用可靠对象核实解决和撤销 "+JSON.stringify({reply,another,quoted}),async()=>{
  const x=await setup();
  const a=x.add("甲页面重试仍打不开");
  if(another)x.add("乙文案也要改");
  x.add(reply,"owner",quoted?{replyTo:{source:"sample",accountKey:"me",kind:"chat",nativeId:"1",revision:"1"}}:{});
  x.db.run("update source_events set analysis='ignored' where id=?",a);
  x.finish();
  expect(x.queued()).toHaveLength(check?1:0);
  if(check)expect(mixedRiskContext(x.core,x.take())).toContain("甲页面重试仍打不开");
  expect(x.db.all("select * from jobs")).toEqual([]);
  expect(x.db.all("select * from grants")).toEqual([]);
});

test("另一位当事人同样报错后声称已解决，或同一人只撤回别的请求，不能销掉原件核查",async()=>{
  const x=await setup();
  x.add("甲页面重试仍打不开");
  x.add("乙页面重试仍打不开");
  x.add("不用再处理了","owner",{replyTo:{source:"sample",accountKey:"me",kind:"chat",nativeId:"2",revision:"1"}});
  x.finish();
  const context=mixedRiskContext(x.core,x.take());
  expect(context).toContain("甲页面重试仍打不开");
  expect(context).not.toContain("乙页面重试仍打不开");
});

test("同批两项未解除的故障后，没引用的‘已解决’不销任一项",async()=>{
  const x=await setup();
  x.add("甲页面重试仍打不开");
  x.add("乙页面重试仍打不开");
  x.add("已解决","owner");
  x.finish();
  const context=mixedRiskContext(x.core,x.take());
  expect(context).toContain("甲页面重试仍打不开");
  expect(context).toContain("乙页面重试仍打不开");
});
