import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "../exam/bench.ts";
import { buildTools } from "../tools.ts";
import type { ChatFact } from "./contracts.ts";
import { markFirstRequests, finishFirstRequests, nextFirstMails } from "../perception/commitments/firstRequest.ts";
import { recordFacts } from "./store.ts";
import { evidence } from "./sources.ts";

let b:Bench;
afterEach(()=>b?.dispose());
async function setup(multiple=false) {
  b=await bench();
  const {core}=b, db=core.store, words=new Map<string,string>();
  core.plug({id:"sample",actions:[],matterText:(_s,_a,key)=>words.get(key),matterAudience:()=>"direct"});
  const tools=buildTools(core);
  const use=async (name:string,args:object) => {
    const result=await tools.find(t=>t.name===name)!.execute(crypto.randomUUID(),args as never,undefined,undefined,undefined as never);
    return (result.content[0] as {text:string}).text;
  };
  let serial=0;
  const receive=async(text:string,extra:Partial<ChatFact>={})=>{
    const owner=extra.origin==="owner", outgoing=owner||extra.origin==="delegated";
    const t=await b.turn(outgoing?"feed":"other",text,{name:"甲"});
    const mail=t.mails[0],nativeId="id"+(++serial);
    b.clock.set(b.clock.now()+1000);
    const f:ChatFact={v:1,source:"sample",accountKey:"me",actorKey:outgoing?"self":"peer",recipientKey:outgoing?"peer":"me",
      chatKey:"room",kind:"chat",nativeId,revision:"1",direction:outgoing?"outgoing":"incoming",origin:"other",
      text,occurredAt:b.clock.now(),receivedAt:b.clock.now(),ref:"sample:"+nativeId,...extra};
    words.set(f.nativeId,text);
    if (!outgoing) mail.sender="sample:"+f.actorKey;
    db.run("update inbox set sender=?,route='wake' where id=?",mail.sender??null,mail.id);
    const [sourceId]=recordFacts(db,[f],{inboxIds:[mail.id]});
    return {turn:t,mail,sourceId,f};
  };
  const req=await receive("请核实 DEV 的上传故障");
  const base={sourceId:req.sourceId,operation:"track",reason:"确认委托",environment:"DEV",checkAt:"2027-03-09 14:00"};
  const first=await use("update_matter",{...base,goal:"上传故障"});
  const matterId=first.match(/matter:v1:[0-9a-f]+/)![0];
  const oid=db.get("select id from matter_obligations")!.id;
  expect(await use("save_todo",{sourceId:req.sourceId,title:"查上传",want:"定位故障",next:"do_now",next_step:"查日志"})).toContain("T1");
  if(multiple)expect(await use("update_matter",{...base,goal:"登录失败",matterId})).toContain("已记录事项");
  const supplement=(sourceId:number,extras={})=>use("update_matter",{operation:"supplement",sourceId,matterId,rev:1,reason:"补充背景",...extras});
  const state=()=>({
    matter:db.get("select goal,state,rev,next_at,next_ref,updated_at from matters"),
    obligations:db.all("select * from matter_obligations"),todos:db.all("select * from todos"),jobs:db.all("select * from jobs"),
    decisions:db.all("select * from matter_decisions"),intents:db.all("select * from matter_intents"),
    holds:db.all("select * from matter_holds"),grants:db.all("select * from grants"),
  });
  return {db,core,receive,req,oid,matterId,supplement,state,use,words};
}

test("R17 首封委托补录材料只关联原任务，保留复查时间、范围和授权，不再补派",async()=>{
  const x=await setup();
  const n=await x.receive("附图里的 Safari 上传按钮是灰色。");
  markFirstRequests(x.core,n.mail,[n.sourceId]);
  const before=x.state();
  expect(await x.supplement(n.sourceId)).toContain("已补充原件");
  expect(x.state()).toEqual(before);
  expect(x.db.get("select analysis from source_events where id=?",n.sourceId)?.analysis).toBe("attached");
  expect(x.db.get("select status from matter_events where source_id=?",n.sourceId)?.status).toBe("processed");
  expect(x.db.get("select last_seq,decided_seq from matters")).toEqual({last_seq:2,decided_seq:2});
  expect(await x.supplement(n.sourceId)).toContain("没做");
  x.core.inbox.done([n.mail.id]);finishFirstRequests(x.core,n.turn);
  expect(nextFirstMails(x.core)).toEqual([]);
  expect(x.state()).toEqual(before);
});

test("同一原件两项责任不猜对象，明确指定后只记到该项，后续引用可核查",async()=>{
  const x=await setup(true);
  const n=await x.receive("上传按钮在窄屏变灰");
  expect(await x.supplement(n.sourceId)).toContain("没做");
  expect(await x.supplement(n.sourceId,{obligationId:"错误编号"})).toContain("没做");
  expect(await x.supplement(n.sourceId,{obligationId:x.oid})).toContain("已补充原件");
  const next=await x.receive("补一张复现截图",{replyTo:evidence(n.f)});
  expect(await x.supplement(next.sourceId,{obligationId:x.oid})).toContain("已补充原件");
});

test("本人直接补充观察结果，不能被认成新承诺或已交付",async()=>{
  const x=await setup();
  const n=await x.receive("我这边也复现了",{origin:"owner"});
  const before=x.state();
  expect(await x.supplement(n.sourceId)).toContain("已补充原件");
  expect(x.state()).toEqual(before);
});

for(const kind of ["其他人","其他账号","其他会话","代发","群里未点名本人发言","过早","撤回","旧修订","原请求失权","已处理","错引用","其他回合","暂停","已结束","错版","漏版","漏目标","新范围","未审变动","暂停建议","改期参数"] as const)
test("拒绝拿补充绕过处理 "+kind,async()=>{
  const x=await setup();
  const n=await x.receive("补充复现步骤",
    kind==="其他人"?{actorKey:"other"}:kind==="其他账号"?{accountKey:"another",recipientKey:"another"}:
    kind==="其他会话"?{chatKey:"another"}:kind==="代发"?{origin:"delegated"}:kind==="群里未点名本人发言"?{origin:"owner",recipientKey:null}:
    kind==="过早"?{occurredAt:x.req.f.occurredAt-1}:kind==="错引用"?{replyTo:{...evidence(x.req.f),nativeId:"wrong"}}:{});
  if(kind==="撤回")x.db.run("update source_events set unavailable='revoked' where id=?",n.sourceId);
  if(kind==="旧修订")recordFacts(x.db,[{...n.f,revision:"2"}]);
  if(kind==="原请求失权")x.words.delete(x.req.f.nativeId);
  if(kind==="已处理")x.db.run("update source_events set analysis='ignored' where id=?",n.sourceId);
  if(kind==="其他回合")await x.receive("新消息");
  if(kind==="暂停"||kind==="已结束")x.db.run("update matters set state=?",kind==="暂停"?"paused":"closed");
  if(kind==="未审变动")x.db.run("update matter_events set status='pending'");
  if(kind==="暂停建议")x.db.run("insert into matter_holds values (1,?,(select id from matters limit 1))",n.sourceId);
  const before=x.state();
  const more=kind==="错版"?{rev:2}:kind==="漏版"?{rev:undefined}:kind==="漏目标"?{matterId:undefined}:
    kind==="新范围"?{goal:"另一个任务"}:kind==="改期参数"?{checkAt:"2027-03-10 10:00"}:{};
  expect(await x.supplement(n.sourceId,more)).toContain("没做");
  expect(x.db.all("select source_id from matter_events")).toEqual([{source_id:x.req.sourceId}]);
  expect(x.state()).toEqual(before);
});

for(const text of ["先不要部署，等我再改", "后天再发", "改到明天下午", "请改为部署 STAGING", "把另一个分支也上 DEV", "请同时新增手机端适配",
  "刚推了新版本 bbbbbbb", "先别做了", "我已经处理好了，不用再跟进", "我确认同意发布", "再开发一个功能", "请把另外一件事也登记一下", "请安排验收后回复我", "先取消", "改用 B 分支", "hold off for now"]) {
  test("变更或新增要求不能只登记补充 "+text,async()=>{
    const x=await setup(), n=await x.receive(text);
    expect(await x.supplement(n.sourceId)).toContain("没做");
    expect(x.db.get("select analysis from source_events where id=?",n.sourceId)?.analysis).toBe("pending");
  });
}

for(const kind of ["已有变更建议","旧原件同号改文","旧待办已停","新个人承诺","新分支","错环境"] as const)
test("不能拿同一账号绕过未定范围或接手新承诺 "+kind,async()=>{
  const x=await setup();
  if(kind==="已有变更建议"){
    const s=await x.receive("请考虑改成新的版本");
    expect(await x.use("update_matter",{operation:"suggest",matterId:x.matterId,sourceId:s.sourceId,reason:"需要核实新版本"})).not.toContain("没做");
  }
  if(kind==="旧原件同号改文")x.words.set(x.req.f.nativeId,"请核实另一件事");
  if(kind==="旧待办已停")x.db.run("update todos set state='stopped'");
  const n=await x.receive(kind==="新个人承诺"?"我会把修复结果交给你":kind==="新分支"?"C 分支也上 DEV":kind==="错环境"?"线索来自 TEST 环境":"补充截图",
    kind==="新个人承诺"?{origin:"owner"}:{});
  const before=x.state();
  expect(await x.supplement(n.sourceId)).toContain("没做");
  expect(x.state()).toEqual(before);
  expect(x.db.get("select analysis from source_events where id=?",n.sourceId)?.analysis).toBe("pending");
});

test("补料里的历史时间不能当成改期，真正改期不能藏在第二个分句",async()=>{
  const x=await setup();
  const n=await x.receive("今天上午 10:15 已复现，附日志。");
  expect(await x.supplement(n.sourceId)).toContain("已补充原件");
  const next=await x.receive("补充截图。改到明天下午。",{segments:[{id:"a",text:"补充截图。"},{id:"b",text:"改到明天下午。"}]});
  expect(await x.supplement(next.sourceId,{segmentId:"a"})).toContain("没做");
});

test("本人的原会话应答已入账后能更新这项跟进，不能代替主人放行或更换目标",async()=>{
  const x=await setup();
  const msg=await x.receive("已经转交同事核查，等结果",{origin:"owner"});
  const keep={id:"T1",known:"已交给同事排查",next:"wait_for",next_step:"等同事反馈",next_at:"2027-03-08 14:00"};
  expect(await x.use("save_todo",keep)).toContain("没做");
  expect(await x.use("update_matter",{sourceId:msg.sourceId,matterId:x.matterId,operation:"respond",reason:"本人确认跟进"})).toContain("已记录");
  expect(await x.use("save_todo",keep)).not.toContain("没做");
  const before=x.state();
  expect(before.todos[0]).toMatchObject({known:keep.known,state:"open",by_owner:0,next_kind:"wait_for"});
  for (const change of [{state:"done"},{state:"stopped"},{title:"替换目标"},{next:"do_now"},{next:"ask_owner"},
    {next_at:"2027-03-10 12:00"},{next_at:null},{sourceId:x.req.sourceId}]) {
    expect(await x.use("save_todo",{...keep,...change})).toContain("没做");
  }
  expect(x.state()).toEqual(before);
});
for(const mode of ["跨会话","失权","已停","已审批","另一人","代发","待决定"] as const)
test("本人会话不能借进展改写受保护事项 "+mode,async()=>{
  const x=await setup();
  const msg=await x.receive("已经转交核实",{origin:mode==="代发"?"delegated":"owner",
    ...(mode==="跨会话"?{chatKey:"other"}:{}),...(mode==="另一人"?{recipientKey:"other"}:{})});
  await x.use("update_matter",{sourceId:msg.sourceId,matterId:x.matterId,operation:"respond",reason:"核对"});
  if(mode==="失权")x.words.delete(msg.f.nativeId);
  if(mode==="已停")x.db.run("update matters set state='paused'");
  if(mode==="已审批")x.db.run("update todos set by_owner=1");
  if(mode==="待决定")x.db.run("update todos set next_kind='ask_owner'");
  const before=x.state();
  expect(await x.use("save_todo",{id:"T1",sourceId:msg.sourceId,known:"已核实",next:"wait_for",next_step:"等回复"})).toContain("没做");
  expect(x.state()).toEqual(before);
});
