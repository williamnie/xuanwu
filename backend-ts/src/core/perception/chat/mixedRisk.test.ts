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
